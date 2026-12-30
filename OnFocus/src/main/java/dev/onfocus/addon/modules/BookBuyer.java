package dev.onfocus.addon.modules;

import dev.onfocus.addon.ChestTrackerMemory;
import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.OnFocusAddon;
import it.unimi.dsi.fastutil.objects.Object2IntMap;
import meteordevelopment.meteorclient.events.game.GameLeftEvent;
import meteordevelopment.meteorclient.events.render.Render3DEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.gui.GuiTheme;
import meteordevelopment.meteorclient.gui.widgets.WWidget;
import meteordevelopment.meteorclient.gui.widgets.containers.WTable;
import meteordevelopment.meteorclient.gui.widgets.containers.WVerticalList;
import meteordevelopment.meteorclient.gui.widgets.pressable.WButton;
import meteordevelopment.meteorclient.gui.widgets.pressable.WMinus;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.ColorSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.renderer.ShapeMode;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.Utils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.render.color.Color;
import meteordevelopment.meteorclient.utils.render.color.SettingColor;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.block.BarrelBlock;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.component.type.ItemEnchantmentsComponent;
import net.minecraft.enchantment.Enchantment;
import net.minecraft.entity.Entity;
import net.minecraft.entity.passive.VillagerEntity;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.nbt.NbtElement;
import net.minecraft.nbt.NbtList;
import net.minecraft.network.packet.c2s.play.SelectMerchantTradeC2SPacket;
import net.minecraft.registry.entry.RegistryEntry;
import net.minecraft.screen.GenericContainerScreenHandler;
import net.minecraft.screen.MerchantScreenHandler;
import net.minecraft.screen.ScreenHandler;
import net.minecraft.screen.slot.Slot;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.village.TradeOffer;
import net.minecraft.village.TradeOfferList;
import net.minecraft.village.VillagerProfession;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * Tops up a barrel with enchanted books from the librarian next to it. Standing still on a barrel
 * starts a run: the barrel is opened to see which book it holds and how many, the librarians in
 * reach are asked for that book, the missing number (or as many as they sell and the inventory pays
 * for) is bought, and the books go into the barrel. One run per visit: stepping off the barrel or
 * jumping on it allows the next one.
 * <p>
 * When the emeralds run out, emerald blocks from the inventory are turned into as many emeralds as the
 * missing books cost and as fit in the inventory next to the books still to be bought.
 * <p>
 * Only books bought in the run are put in the barrel, never those the player already carried.
 * <p>
 * Every barrel read this way is remembered with its book. When the module is turned on again, the Chest
 * Tracker mod is asked what those barrels hold, and the ones short of books are highlighted until filled.
 */
public class BookBuyer extends Module {
    private static final int OPEN_TIMEOUT_TICKS = 40;
    /** The contents come in a packet right after the open one: a few ticks before reading them. */
    private static final int READ_DELAY_TICKS = 4;
    private static final int OPEN_ATTEMPTS = 3;
    /** How long a trade may make no progress (the server took a click back, the offer does not fill). */
    private static final int STALL_TICKS = 60;
    /** One slot for the book, two for the payment that returns from the trade slots: else it would be dropped. */
    private static final int MIN_FREE_SLOTS = 3;
    private static final int OUTPUT_SLOT = 2;

    /** Slots of the player's own inventory screen: the 2x2 grid's result and its first slot. */
    private static final int CRAFT_RESULT = 0;
    private static final int CRAFT_INPUT = 1;
    private static final int EMERALDS_PER_BLOCK = 9;
    /** The payment left in the trade slots comes back a moment after the trade closes: counted only then. */
    private static final int CRAFT_START_TICKS = 10;
    /** Blocks put in the grid one by one within a tick; the rest follow in the next ticks. */
    private static final int BLOCKS_PER_TICK = 5;

    /** Chest Tracker loads a server's memory while joining it: how long to wait for it, and how often to ask again. */
    private static final int CHECK_START_TICKS = 20;
    private static final int CHECK_TIMEOUT_TICKS = 200;
    private static final int REFRESH_TICKS = 20;
    private static final int BARREL_SLOTS = 27;
    /** Barrels named in the chat message; the rest are only counted. */
    private static final int MAX_LISTED = 10;

    private final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgHighlight = settings.createGroup("Highlight");

    private final Setting<Integer> target = sgGeneral.add(new IntSetting.Builder()
        .name("target")
        .description("How many books a barrel should hold; 27 is a full barrel.")
        .defaultValue(27)
        .range(1, 27)
        .sliderRange(1, 27)
        .build()
    );

    private final Setting<Integer> maxPrice = sgGeneral.add(new IntSetting.Builder()
        .name("max-price")
        .description("The most emeralds to pay for one book.")
        .defaultValue(64)
        .range(1, 64)
        .sliderRange(1, 64)
        .build()
    );

    private final Setting<Boolean> craftBlocks = sgGeneral.add(new BoolSetting.Builder()
        .name("craft-blocks")
        .description("When the emeralds run out, turn emerald blocks from your inventory into emeralds: only as many as the missing books cost and as there is room for.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Integer> standTicks = sgGeneral.add(new IntSetting.Builder()
        .name("stand-ticks")
        .description("How many ticks you have to stand still on a barrel before it is opened, so that walking over barrels opens nothing.")
        .defaultValue(8)
        .range(1, 100)
        .sliderRange(1, 40)
        .build()
    );

    private final Setting<Integer> clickDelay = sgGeneral.add(new IntSetting.Builder()
        .name("click-delay")
        .description("Ticks between two books bought or put away. Raise it if the server takes clicks back.")
        .defaultValue(2)
        .range(1, 20)
        .sliderRange(1, 10)
        .build()
    );

    private final Setting<Boolean> highlight = sgHighlight.add(new BoolSetting.Builder()
        .name("highlight-barrels")
        .description("Highlight the remembered barrels that are short of books, going by what Chest Tracker last saw in them. Needs the Chest Tracker mod.")
        .defaultValue(true)
        .build()
    );

    private final Setting<SettingColor> shortColor = sgHighlight.add(new ColorSetting.Builder()
        .name("not-full-color")
        .description("Color of the barrels short of books.")
        .defaultValue(new SettingColor(255, 60, 60, 70))
        .visible(highlight::get)
        .build()
    );

    private final Setting<SettingColor> unknownColor = sgHighlight.add(new ColorSetting.Builder()
        .name("unknown-color")
        .description("Color of the remembered barrels Chest Tracker knows nothing about. Open one to have it checked.")
        .defaultValue(new SettingColor(255, 200, 40, 70))
        .visible(highlight::get)
        .build()
    );

    private enum Phase { IDLE, OPEN_BARREL, BARREL, OPEN_VILLAGER, TRADE, CRAFT }

    private Phase phase = Phase.IDLE;
    private int phaseTicks;
    private int screenTicks;
    private int attempts;
    private int delay;
    private int stall;

    /** The barrel of this visit's run, also once the run is over. */
    private BlockPos barrel;
    private int stillTicks;
    private Vec3d lastPos;

    /** The book the barrel holds: its enchantments and levels. */
    private Map<RegistryEntry<Enchantment>, Integer> wanted;
    private int countBefore;
    private int missing;
    /** Inventory indexes the bought books were put in. */
    private final Set<Integer> bought = new TreeSet<>();
    private final Set<Integer> triedVillagers = new HashSet<>();
    private Entity villager;
    /** Whether the barrel is only opened to put books away, with nothing more to buy. */
    private boolean lastDeposit;
    /** What the emeralds being crafted are for: one book's price, and how many books are still to be bought. */
    private int craftPrice;
    private int craftBooks;
    /** Blocks still to put in the crafting grid, or -1 before that is worked out. */
    private int blocksLeft;
    /** Why less than the missing number was bought. */
    private String reason;

    /** Barrels of all servers that were found with enchanted books in them. */
    private final List<KnownBarrel> known = new ArrayList<>();
    /** Those here that are to be highlighted. */
    private List<Shortage> shortages = List.of();
    /** Ticks since the module was turned on or the server joined. */
    private int checkTicks;
    /** Whether the outcome of the check was told since then. */
    private boolean checkTold;

    public BookBuyer() {
        super(OnFocusAddon.WORK, "book-buyer", "Stand on a barrel next to a librarian: buys the enchanted books the barrel is short of and puts them in it. Emeralds are taken from your inventory. Remembers the barrels, and highlights the ones Chest Tracker says are not full.");
    }

    @Override
    public void onActivate() {
        reset();
    }

    @Override
    public void onDeactivate() {
        if (phase != Phase.IDLE && mc.player != null) {
            if (phase == Phase.CRAFT) emptyGrid();
            closeScreen();
        }
        reset();
    }

    @EventHandler
    private void onGameLeft(GameLeftEvent event) {
        reset();
    }

    private void reset() {
        setPhase(Phase.IDLE);
        barrel = null;
        lastPos = null;
        stillTicks = 0;
        shortages = List.of();
        checkTicks = 0;
        checkTold = false;
        clearRun();
    }

    private void clearRun() {
        wanted = null;
        villager = null;
        bought.clear();
        triedVillagers.clear();
        reason = null;
        lastDeposit = false;
        attempts = 0;
    }

    private void setPhase(Phase next) {
        phase = next;
        phaseTicks = 0;
        screenTicks = 0;
        stall = 0;
        delay = 0;
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        if (mc.player == null || mc.world == null || mc.interactionManager == null) {
            reset();
            return;
        }
        checkBarrels();
        phaseTicks++;
        if (delay > 0) delay--;
        switch (phase) {
            case IDLE -> awaitBarrel();
            case OPEN_BARREL -> openBarrel();
            case BARREL -> useBarrel();
            case OPEN_VILLAGER -> openVillager();
            case TRADE -> trade();
            case CRAFT -> craft();
        }
    }

    // Barrel

    private void awaitBarrel() {
        Vec3d pos = mc.player.getPos();
        boolean still = lastPos != null && pos.squaredDistanceTo(lastPos) < 1.0E-4;
        lastPos = pos;

        BlockPos under = BlockPos.ofFloored(pos.x, pos.y - 0.2, pos.z);
        if (!(mc.world.getBlockState(under).getBlock() instanceof BarrelBlock)) {
            barrel = null;
            stillTicks = 0;
            return;
        }
        if (under.equals(barrel)) return; // this visit's run is over
        if (!still || !canOpen()) {
            stillTicks = 0;
            return;
        }
        if (++stillTicks < standTicks.get()) return;
        stillTicks = 0;
        clearRun();
        barrel = under.toImmutable();
        setPhase(Phase.OPEN_BARREL);
    }

    /** Nothing else is open, and a right click opens blocks (not while sneaking). */
    private boolean canOpen() {
        return mc.currentScreen == null && mc.player.currentScreenHandler == mc.player.playerScreenHandler
            && mc.player.playerScreenHandler.getCursorStack().isEmpty() && !mc.player.isSneaking();
    }

    private void openBarrel() {
        if (!mc.player.canInteractWithBlockAt(barrel, 0)) {
            finish("the barrel is out of reach");
            return;
        }
        if (!canOpen()) return;
        if (++attempts > OPEN_ATTEMPTS) {
            finish("the barrel does not open");
            return;
        }
        Vec3d at = Vec3d.ofCenter(barrel).add(0, 0.5, 0);
        BlockHitResult hit = new BlockHitResult(at, Direction.UP, barrel, false);
        Rotations.rotate(Rotations.getYaw(at), Rotations.getPitch(at), () -> mc.interactionManager.interactBlock(mc.player, Hand.MAIN_HAND, hit));
        setPhase(Phase.BARREL);
    }

    private void useBarrel() {
        if (!(mc.player.currentScreenHandler instanceof GenericContainerScreenHandler handler)) {
            if (screenTicks > 0) finish("the barrel was closed");
            else if (phaseTicks > OPEN_TIMEOUT_TICKS) setPhase(Phase.OPEN_BARREL);
            return;
        }
        attempts = 0;
        if (++screenTicks < READ_DELAY_TICKS || delay > 0) return;
        if (!handler.getCursorStack().isEmpty()) return;
        int size = handler.getRows() * 9;

        if (wanted == null) {
            wanted = mostCommonBook(handler, size);
            if (wanted == null) {
                finish("there are no enchanted books in the barrel, so there is no telling which to buy");
                return;
            }
            countBefore = count(handler, size);
            remember();
        }

        if (!bought.isEmpty()) {
            putAway(handler, size);
            return;
        }

        int have = count(handler, size);
        missing = Math.min(target.get() - have, freeSlots(handler, size));
        if (missing <= 0 || lastDeposit) {
            report(have);
            finish(null);
            return;
        }
        closeScreen();
        villager = null;
        setPhase(Phase.OPEN_VILLAGER);
    }

    /** One bought book into the barrel. */
    private void putAway(GenericContainerScreenHandler handler, int size) {
        Iterator<Integer> slots = bought.iterator();
        int index = slots.next();
        if (!isWanted(mc.player.getInventory().getStack(index))) {
            // The server took that purchase back, or the book was moved
            slots.remove();
            return;
        }
        if (freeSlots(handler, size) == 0) {
            reason = "the barrel is full, " + bought.size() + " bought stay in your inventory";
            bought.clear();
            lastDeposit = true;
            return;
        }
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return;
        mc.interactionManager.clickSlot(handler.syncId, playerSlotId(handler, index), 0, SlotActionType.QUICK_MOVE, mc.player);
        slots.remove();
        // The last one: the server's corrections come before the count
        delay = bought.isEmpty() ? Math.max(clickDelay.get(), READ_DELAY_TICKS) : clickDelay.get();
    }

    private static int freeSlots(ScreenHandler handler, int size) {
        int free = 0;
        for (int i = 0; i < size; i++) if (handler.getSlot(i).getStack().isEmpty()) free++;
        return free;
    }

    private int count(ScreenHandler handler, int size) {
        int count = 0;
        for (int i = 0; i < size; i++) {
            ItemStack stack = handler.getSlot(i).getStack();
            if (isWanted(stack)) count += stack.getCount();
        }
        return count;
    }

    private static Map<RegistryEntry<Enchantment>, Integer> mostCommonBook(ScreenHandler handler, int size) {
        Map<Map<RegistryEntry<Enchantment>, Integer>, Integer> counts = new HashMap<>();
        for (int i = 0; i < size; i++) {
            Map<RegistryEntry<Enchantment>, Integer> book = bookOf(handler.getSlot(i).getStack());
            if (book != null) counts.merge(book, 1, Integer::sum);
        }
        return counts.entrySet().stream().max(Map.Entry.comparingByValue()).map(Map.Entry::getKey).orElse(null);
    }

    // Remembered barrels

    private void remember() {
        String server = Utils.getWorldName();
        String dimension = dimension();
        KnownBarrel now = new KnownBarrel(server, dimension, barrel, bookIds(wanted), bookName(wanted));
        for (int i = 0; i < known.size(); i++) {
            KnownBarrel old = known.get(i);
            if (!old.isAt(server, dimension) || !old.pos.equals(barrel)) continue;
            if (old.book.equals(now.book)) return;
            known.set(i, now);
            Modules.get().save();
            return;
        }
        known.add(now);
        Modules.get().save();
    }

    /** Asks Chest Tracker about the barrels here from time to time; tells the outcome once. */
    private void checkBarrels() {
        checkTicks++;
        if (checkTicks < CHECK_START_TICKS || checkTicks % REFRESH_TICKS != 0) return;
        String server = Utils.getWorldName();
        String dimension = dimension();
        List<KnownBarrel> here = known.stream().filter(barrel -> barrel.isAt(server, dimension) && !isGone(barrel.pos)).toList();
        if (here.isEmpty()) {
            shortages = List.of();
            // Barrels met from now on are this pass's own: they are asked about next time
            checkTold = true;
            return;
        }
        if (!ChestTrackerMemory.isLoaded()) {
            shortages = List.of();
            if (checkTold || ChestTrackerMemory.isInstalled() && checkTicks < CHECK_TIMEOUT_TICKS) return;
            warning(ChestTrackerMemory.isInstalled()
                ? "Chest Tracker has no memory loaded for this server, so the barrels cannot be checked."
                : "Chest Tracker is not installed, so the barrels cannot be checked.");
            checkTold = true;
            return;
        }

        List<Shortage> found = new ArrayList<>();
        for (KnownBarrel barrel : here) {
            List<ItemStack> items = ChestTrackerMemory.itemsAt(barrel.pos);
            if (items == null) {
                found.add(new Shortage(barrel, -1));
                continue;
            }
            int have = 0;
            int used = 0;
            for (ItemStack stack : items) {
                if (!stack.isEmpty()) used++;
                Map<RegistryEntry<Enchantment>, Integer> book = bookOf(stack);
                if (book != null && barrel.book.equals(bookIds(book))) have += stack.getCount();
            }
            // With other things in every free slot there is nothing to add
            if (have < target.get() && used < BARREL_SLOTS) found.add(new Shortage(barrel, have));
        }
        shortages = found;
        if (!checkTold) tellCheck(here.size());
        checkTold = true;
    }

    private void tellCheck(int total) {
        if (shortages.isEmpty()) {
            info("All (highlight)%d(default) remembered barrels are full.", total);
            return;
        }
        List<Shortage> lacking = shortages.stream().filter(shortage -> shortage.have >= 0).toList();
        int unknown = shortages.size() - lacking.size();
        if (!lacking.isEmpty()) {
            String names = String.join("; ", lacking.stream().limit(MAX_LISTED)
                .map(shortage -> shortage.barrel.name + " " + shortage.have + "/" + target.get()).toList());
            if (lacking.size() > MAX_LISTED) names += "; and " + (lacking.size() - MAX_LISTED) + " more";
            info("(highlight)%d(default) of %d remembered barrels are not full: %s.", lacking.size(), total, names);
        }
        if (unknown > 0) info("Chest Tracker knows nothing about (highlight)%d(default) of %d remembered barrels.", unknown, total);
    }

    /** The place is loaded and there is no barrel any more. */
    private boolean isGone(BlockPos pos) {
        return mc.world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4)
            && !(mc.world.getBlockState(pos).getBlock() instanceof BarrelBlock);
    }

    private String dimension() {
        return mc.world.getRegistryKey().getValue().toString();
    }

    @EventHandler
    private void onRender(Render3DEvent event) {
        if (!highlight.get()) return;
        for (Shortage shortage : shortages) {
            SettingColor side = shortage.have < 0 ? unknownColor.get() : shortColor.get();
            event.renderer.box(shortage.barrel.pos, side, new Color(side.r, side.g, side.b, 255), ShapeMode.Both, 0);
        }
    }

    @Override
    public WWidget getWidget(GuiTheme theme) {
        WVerticalList list = theme.verticalList();
        list.add(theme.horizontalSeparator("Remembered barrels")).expandX();
        WTable table = list.add(theme.table()).expandX().widget();
        fillBarrels(theme, table);
        WButton forget = list.add(theme.button("Forget all")).expandX().widget();
        forget.action = () -> {
            known.clear();
            forgotten(theme, table);
        };
        return list;
    }

    private void fillBarrels(GuiTheme theme, WTable table) {
        table.clear();
        if (known.isEmpty()) {
            table.add(theme.label("None yet - walk over the barrels once with the module on."));
            return;
        }
        for (KnownBarrel barrel : known) {
            String dimension = barrel.dimension.substring(barrel.dimension.indexOf(':') + 1);
            table.add(theme.label(barrel.name)).expandCellX();
            table.add(theme.label(barrel.pos.toShortString() + " · " + dimension + " · " + barrel.server));
            WMinus delete = table.add(theme.minus()).widget();
            delete.action = () -> {
                known.remove(barrel);
                forgotten(theme, table);
            };
            table.row();
        }
    }

    private void forgotten(GuiTheme theme, WTable table) {
        shortages = shortages.stream().filter(shortage -> known.contains(shortage.barrel)).toList();
        Modules.get().save();
        fillBarrels(theme, table);
    }

    @Override
    public NbtCompound toTag() {
        NbtCompound tag = super.toTag();
        if (tag == null) return null;
        NbtList list = new NbtList();
        for (KnownBarrel barrel : known) {
            NbtCompound barrelTag = new NbtCompound();
            barrelTag.putString("server", barrel.server);
            barrelTag.putString("dimension", barrel.dimension);
            barrelTag.putLong("pos", barrel.pos.asLong());
            barrelTag.putString("name", barrel.name);
            NbtCompound book = new NbtCompound();
            barrel.book.forEach(book::putInt);
            barrelTag.put("book", book);
            list.add(barrelTag);
        }
        tag.put("barrels", list);
        return tag;
    }

    @Override
    public BookBuyer fromTag(NbtCompound tag) {
        known.clear();
        NbtList list = tag.getList("barrels", NbtElement.COMPOUND_TYPE);
        for (int i = 0; i < list.size(); i++) {
            NbtCompound barrelTag = list.getCompound(i);
            NbtCompound bookTag = barrelTag.getCompound("book");
            Map<String, Integer> book = new HashMap<>();
            for (String id : bookTag.getKeys()) book.put(id, bookTag.getInt(id));
            known.add(new KnownBarrel(barrelTag.getString("server"), barrelTag.getString("dimension"),
                BlockPos.fromLong(barrelTag.getLong("pos")), book, barrelTag.getString("name")));
        }
        super.fromTag(tag);
        return this;
    }

    /** A barrel and the book it is for, by enchantment ids: registry entries change with every connection. */
    private record KnownBarrel(String server, String dimension, BlockPos pos, Map<String, Integer> book, String name) {
        private boolean isAt(String server, String dimension) {
            return this.server.equals(server) && this.dimension.equals(dimension);
        }
    }

    /** @param have how many books the barrel holds, or -1 when Chest Tracker does not know */
    private record Shortage(KnownBarrel barrel, int have) {
    }

    // Villager

    private void openVillager() {
        if (!canOpen() || delay > 0) return;
        if (villager == null) {
            villager = nextLibrarian();
            attempts = 0;
            if (villager == null) {
                if (reason == null) reason = triedVillagers.isEmpty() ? "there is no librarian within reach" : "no librarian within reach sells this book";
                endTrading();
                return;
            }
        }
        if (villager.isRemoved() || !mc.player.canInteractWithEntity(villager, 0) || ++attempts > OPEN_ATTEMPTS) {
            if (reason == null) reason = "the librarian does not open trades";
            nextVillager();
            return;
        }
        Entity entity = villager;
        Vec3d at = entity.getBoundingBox().getCenter();
        Rotations.rotate(Rotations.getYaw(at), Rotations.getPitch(at), () -> mc.interactionManager.interactEntity(mc.player, entity, Hand.MAIN_HAND));
        setPhase(Phase.TRADE);
    }

    private Entity nextLibrarian() {
        Entity best = null;
        double bestDistance = Double.MAX_VALUE;
        for (Entity entity : mc.world.getEntities()) {
            if (!(entity instanceof VillagerEntity librarian) || !librarian.isAlive() || librarian.isBaby()) continue;
            if (librarian.getVillagerData().getProfession() != VillagerProfession.LIBRARIAN) continue;
            if (triedVillagers.contains(entity.getId()) || !mc.player.canInteractWithEntity(entity, 0)) continue;
            double distance = mc.player.squaredDistanceTo(entity);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = entity;
            }
        }
        return best;
    }

    private void nextVillager() {
        if (villager != null) triedVillagers.add(villager.getId());
        villager = null;
        closeScreen();
        setPhase(Phase.OPEN_VILLAGER);
    }

    /** No more to buy for now: the bought books go into the barrel. */
    private void endTrading() {
        closeScreen();
        attempts = 0;
        lastDeposit = true;
        if (bought.isEmpty()) {
            finish(reason);
            return;
        }
        setPhase(Phase.OPEN_BARREL);
    }

    private void trade() {
        if (!(mc.player.currentScreenHandler instanceof MerchantScreenHandler handler)) {
            if (screenTicks > 0) {
                reason = "the trade was closed";
                endTrading();
            } else if (phaseTicks > OPEN_TIMEOUT_TICKS) setPhase(Phase.OPEN_VILLAGER);
            return;
        }
        if (++screenTicks < READ_DELAY_TICKS || delay > 0) return;
        if (++stall > STALL_TICKS) {
            if (reason == null) reason = "the trade got stuck";
            nextVillager();
            return;
        }
        TradeOfferList offers = handler.getRecipes();
        if (offers.isEmpty()) return; // still on the way

        ItemStack cursor = handler.getCursorStack();
        if (!cursor.isEmpty()) {
            if (isWanted(cursor) && InventoryLock.claim(this, InventoryLock.WORK)) placeBook(handler);
            return;
        }

        int index = -1;
        boolean tooExpensive = false;
        for (int i = 0; i < offers.size() && index == -1; i++) {
            TradeOffer offer = offers.get(i);
            if (!isWanted(offer.getSellItem())) continue;
            if (price(offer) > maxPrice.get()) tooExpensive = true;
            else index = i;
        }
        if (index == -1) {
            if (tooExpensive) reason = "the book costs more than max-price";
            nextVillager();
            return;
        }
        if (bought.size() >= missing) {
            endTrading();
            return;
        }
        TradeOffer offer = offers.get(index);
        if (offer.isDisabled()) {
            reason = "the librarian is sold out";
            nextVillager();
            return;
        }
        if (emptySlots() < MIN_FREE_SLOTS) {
            if (bought.isEmpty()) {
                reason = "at least " + MIN_FREE_SLOTS + " free inventory slots are needed";
                endTrading();
                return;
            }
            // Put these away and come back to the same librarian for the rest
            closeScreen();
            attempts = 0;
            setPhase(Phase.OPEN_BARREL);
            return;
        }

        if (!isWanted(handler.getSlot(OUTPUT_SLOT).getStack())) {
            String lacking = lacking(handler, offer);
            if (lacking != null) {
                int books = Math.min(missing - bought.size(), offer.getMaxUses() - offer.getUses());
                if (craftBlocks.get() && count(Items.EMERALD_BLOCK) > 0 && lacksOnlyEmeralds(handler, offer)) {
                    craftPrice = price(offer);
                    craftBooks = books;
                    blocksLeft = -1;
                    closeScreen();
                    setPhase(Phase.CRAFT);
                    return;
                }
                reason = lacking;
                endTrading();
                return;
            }
            if (!InventoryLock.claim(this, InventoryLock.WORK)) return;
            // What a click on the offer does: the payment moves into the trade slots
            handler.setRecipeIndex(index);
            handler.switchTo(index);
            mc.getNetworkHandler().sendPacket(new SelectMerchantTradeC2SPacket(index));
            delay = clickDelay.get();
            return;
        }

        if (!InventoryLock.claim(this, InventoryLock.WORK)) return;
        // One at a time: a shift click would buy as many as the payment in the slots is enough for
        click(handler, OUTPUT_SLOT);
        if (isWanted(handler.getCursorStack())) placeBook(handler);
        delay = clickDelay.get();
    }

    private void placeBook(MerchantScreenHandler handler) {
        PlayerInventory inventory = mc.player.getInventory();
        for (int i = 35; i >= 0; i--) {
            if (!inventory.getStack(i).isEmpty()) continue;
            click(handler, playerSlotId(handler, i));
            bought.add(i);
            stall = 0;
            return;
        }
    }

    private int emptySlots() {
        int empty = 0;
        for (int i = 0; i < 36; i++) if (mc.player.getInventory().getStack(i).isEmpty()) empty++;
        return empty;
    }

    private static int price(TradeOffer offer) {
        int price = 0;
        for (ItemStack cost : costs(offer)) if (cost.isOf(Items.EMERALD)) price += cost.getCount();
        return price;
    }

    private static List<ItemStack> costs(TradeOffer offer) {
        List<ItemStack> costs = new ArrayList<>();
        costs.add(offer.getDisplayedFirstBuyItem());
        if (!offer.getDisplayedSecondBuyItem().isEmpty()) costs.add(offer.getDisplayedSecondBuyItem());
        return costs;
    }

    /** What one more book cannot be paid with, or null when it can. */
    private String lacking(MerchantScreenHandler handler, TradeOffer offer) {
        for (ItemStack cost : costs(offer)) {
            int have = payment(handler, cost.getItem());
            if (have < cost.getCount()) {
                return "not enough of " + cost.getName().getString() + " (one costs " + cost.getCount() + ", you have " + have + ")";
            }
        }
        return null;
    }

    private static int payment(MerchantScreenHandler handler, Item item) {
        int have = 0;
        for (Slot slot : handler.slots) {
            if (slot.id != OUTPUT_SLOT && slot.getStack().isOf(item)) have += slot.getStack().getCount();
        }
        return have;
    }

    private static boolean lacksOnlyEmeralds(MerchantScreenHandler handler, TradeOffer offer) {
        for (ItemStack cost : costs(offer)) {
            if (!cost.isOf(Items.EMERALD) && payment(handler, cost.getItem()) < cost.getCount()) return false;
        }
        return true;
    }

    // Emerald blocks

    /** Turns emerald blocks into emeralds in the 2x2 grid, then goes back to the librarian. */
    private void craft() {
        if (!canOpen() || delay > 0) return;
        ScreenHandler handler = mc.player.playerScreenHandler;
        if (blocksLeft == -1) {
            if (phaseTicks < CRAFT_START_TICKS) return;
            for (int i = CRAFT_INPUT; i < CRAFT_INPUT + 4; i++) {
                if (handler.getSlot(i).getStack().isEmpty()) continue;
                reason = "the crafting grid in your inventory is not empty";
                endTrading();
                return;
            }
            blocksLeft = blocksToCraft();
            if (blocksLeft > 0) return;
            if (!bought.isEmpty()) {
                // The bought books take the room: they are put away first
                attempts = 0;
                setPhase(Phase.OPEN_BARREL);
                return;
            }
            reason = "there is no room in your inventory to turn emerald blocks into emeralds";
            endTrading();
            return;
        }
        if (++stall > STALL_TICKS) {
            emptyGrid();
            reason = "emerald blocks could not be crafted into emeralds";
            endTrading();
            return;
        }

        if (blocksLeft > 0) {
            if (InventoryLock.claim(this, InventoryLock.WORK)) loadGrid(handler);
            return;
        }
        if (handler.getSlot(CRAFT_INPUT).getStack().isEmpty()) {
            attempts = 0;
            setPhase(Phase.OPEN_VILLAGER);
            delay = READ_DELAY_TICKS;
            return;
        }
        // The result is only known to the server: it comes in a packet
        if (!handler.getSlot(CRAFT_RESULT).getStack().isOf(Items.EMERALD)) return;
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return;
        // Crafts everything in the grid at once; there is room for all of it
        mc.interactionManager.clickSlot(handler.syncId, CRAFT_RESULT, 0, SlotActionType.QUICK_MOVE, mc.player);
        delay = CRAFT_START_TICKS;
    }

    /** Puts blocks in the grid; nothing stays on the cursor after the tick. */
    private void loadGrid(ScreenHandler handler) {
        int index = -1;
        for (int i = 0; i < 36 && index == -1; i++) {
            if (mc.player.getInventory().getStack(i).isOf(Items.EMERALD_BLOCK)) index = i;
        }
        if (index == -1) {
            blocksLeft = 0;
            return;
        }
        int stackSize = mc.player.getInventory().getStack(index).getCount();
        int slot = playerSlotId(handler, index);
        click(handler, slot);
        if (stackSize <= blocksLeft) {
            click(handler, CRAFT_INPUT);
            blocksLeft -= stackSize;
        } else {
            int blocks = Math.min(blocksLeft, BLOCKS_PER_TICK);
            for (int i = 0; i < blocks; i++) mc.interactionManager.clickSlot(handler.syncId, CRAFT_INPUT, 1, SlotActionType.PICKUP, mc.player);
            click(handler, slot);
            blocksLeft -= blocks;
        }
        stall = 0;
        // After the last one, the result has to come back from the server
        delay = clickDelay.get();
    }

    /** Blocks left in the grid go back into the inventory. */
    private void emptyGrid() {
        ScreenHandler handler = mc.player.playerScreenHandler;
        if (mc.player.currentScreenHandler != handler || !handler.getSlot(CRAFT_INPUT).getStack().isOf(Items.EMERALD_BLOCK)) return;
        mc.interactionManager.clickSlot(handler.syncId, CRAFT_INPUT, 0, SlotActionType.QUICK_MOVE, mc.player);
    }

    /**
     * How many blocks to craft: enough for the books still to be bought, but only as many as leave room
     * for the books they pay for. In a nearly full inventory, as many as fit next to the slots a trade
     * needs. 0 when not even one block's emeralds fit.
     */
    private int blocksToCraft() {
        int emeralds = count(Items.EMERALD);
        int needed = Math.ceilDiv(Math.max(0, craftPrice * craftBooks - emeralds), EMERALDS_PER_BLOCK);
        int most = Math.min(Math.min(needed, count(Items.EMERALD_BLOCK)), Items.EMERALD_BLOCK.getMaxCount());
        int room = 0;
        for (int i = 0; i < 36; i++) {
            ItemStack stack = mc.player.getInventory().getStack(i);
            // Only plain emeralds: crafted ones do not stack with renamed ones
            if (ItemStack.areItemsAndComponentsEqual(stack, new ItemStack(Items.EMERALD))) room += stack.getMaxCount() - stack.getCount();
        }
        int empty = emptySlots();
        int fits = 0;
        for (int blocks = most; blocks > 0; blocks--) {
            int slots = Math.ceilDiv(Math.max(0, blocks * EMERALDS_PER_BLOCK - room), Items.EMERALD.getMaxCount());
            int books = Math.min(craftBooks, (emeralds + blocks * EMERALDS_PER_BLOCK) / craftPrice);
            if (books > 0 && slots + books + MIN_FREE_SLOTS - 1 <= empty) return blocks;
            if (fits == 0 && slots + MIN_FREE_SLOTS <= empty) fits = blocks;
        }
        return fits;
    }

    private int count(Item item) {
        int count = 0;
        for (int i = 0; i < 36; i++) {
            ItemStack stack = mc.player.getInventory().getStack(i);
            if (stack.isOf(item)) count += stack.getCount();
        }
        return count;
    }

    // Common

    private void report(int have) {
        String name = bookName(wanted);
        if (have > countBefore) Notices.progress(this, "Bought (highlight)%d(default) %s: the barrel holds %d of %d.", have - countBefore, name, have, target.get());
        else if (have >= target.get()) info("%s: the barrel already holds %d of %d.", name, have, target.get());
        else if (reason == null) info("%s: the barrel holds %d of %d and has no free slot.", name, have, target.get());
        if (have < target.get() && reason != null) warning("%s: %d still missing, %s.", name, target.get() - have, reason);
    }

    /** Ends this visit's run; a problem is told, along with books that did not get into the barrel. */
    private void finish(String problem) {
        closeScreen();
        if (problem != null) {
            warning("%s%s.", wanted == null ? "" : bookName(wanted) + ": ", problem);
            if (!bought.isEmpty()) warning("%d bought books stay in your inventory.", bought.size());
        }
        clearRun();
        setPhase(Phase.IDLE);
    }

    private void closeScreen() {
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) mc.player.closeHandledScreen();
    }

    private boolean isWanted(ItemStack stack) {
        return wanted != null && wanted.equals(bookOf(stack));
    }

    /** An enchanted book's enchantments and levels, or null for anything else. */
    private static Map<RegistryEntry<Enchantment>, Integer> bookOf(ItemStack stack) {
        if (!stack.isOf(Items.ENCHANTED_BOOK)) return null;
        ItemEnchantmentsComponent stored = stack.get(DataComponentTypes.STORED_ENCHANTMENTS);
        if (stored == null || stored.isEmpty()) return null;
        Map<RegistryEntry<Enchantment>, Integer> book = new HashMap<>();
        for (Object2IntMap.Entry<RegistryEntry<Enchantment>> entry : stored.getEnchantmentEntries()) book.put(entry.getKey(), entry.getIntValue());
        return book;
    }

    private static Map<String, Integer> bookIds(Map<RegistryEntry<Enchantment>, Integer> book) {
        Map<String, Integer> ids = new HashMap<>();
        book.forEach((enchantment, level) -> ids.put(enchantment.getIdAsString(), level));
        return ids;
    }

    private static String bookName(Map<RegistryEntry<Enchantment>, Integer> book) {
        return String.join(", ", book.entrySet().stream().map(entry -> Enchantment.getName(entry.getKey(), entry.getValue()).getString()).toList());
    }

    /** The handler's slot id of the player's inventory index (0-8 hotbar, 9-35 main). */
    private static int playerSlotId(ScreenHandler handler, int inventoryIndex) {
        for (Slot slot : handler.slots) {
            if (slot.inventory instanceof PlayerInventory && slot.getIndex() == inventoryIndex) return slot.id;
        }
        return -1;
    }

    private void click(ScreenHandler handler, int slotId) {
        mc.interactionManager.clickSlot(handler.syncId, slotId, 0, SlotActionType.PICKUP, mc.player);
    }
}
