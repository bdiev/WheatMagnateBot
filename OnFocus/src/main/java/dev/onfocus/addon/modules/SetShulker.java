package dev.onfocus.addon.modules;

import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.events.entity.player.InteractBlockEvent;
import meteordevelopment.meteorclient.events.game.OpenScreenEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.settings.StringSetting;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.block.ShulkerBoxBlock;
import net.minecraft.client.gui.screen.ingame.ShulkerBoxScreen;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.component.type.ContainerComponent;
import net.minecraft.component.type.EquippableComponent;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.BlockItem;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.nbt.NbtElement;
import net.minecraft.nbt.NbtList;
import net.minecraft.registry.Registries;
import net.minecraft.screen.ScreenHandler;
import net.minecraft.screen.ShulkerBoxScreenHandler;
import net.minecraft.screen.slot.Slot;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.text.Text;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * A gear shulker: open an empty shulker whose name has the keyword ("Set") and everything you carry
 * goes in - the armor first, then the offhand, the hotbar and the inventory, as far as 27 slots go -
 * the place each came from remembered; open it again with things in it and everything goes back where
 * it was - armor worn, the offhand item in the offhand, the rest in its slot. Placing such a shulker
 * opens it by itself, so placing is all it takes.
 * <p>
 * Armor can't be clicked while a container is open, so it's taken off (or put on) with the shulker
 * closed, and the shulker is opened again for the rest. When a shulker is clearly going to be packed
 * (an empty one placed, or one known to be a gear shulker clicked) and the inventory has room, the
 * armor comes off before it's opened, so it's all packed at one opening.
 * <p>
 * The gear shulker's screen isn't shown (hide-screen): the shulker is open all the same, only out of
 * sight, and is closed as soon as the work is done - a click is all it takes to dress or undress.
 * <p>
 * Always on: it does nothing until a shulker with the keyword is opened, and turning it off is ignored.
 * <p>
 * Places are kept as player inventory indices: 0-35 inventory (0-8 hotbar), 36-39 armor (feet to
 * head), 40 the offhand. Layouts are kept per shulker name and saved with the module.
 * <p>
 * Everything it decides and every click it makes goes to {@code .minecraft/onfocus/logs/set-shulker.log},
 * with the inventory and the shulker's contents before and after, to find out what went wrong when it does.
 */
public class SetShulker extends Module {
    private static final ModuleLog FILE_LOG = new ModuleLog("set-shulker", "SetShulker");

    private static final int ARMOR_FEET = 36, ARMOR_HEAD = 39, OFFHAND = 40;
    private static final int SHULKER_SLOTS = 27;
    /** Ticks a freshly opened shulker is left alone for its contents to arrive from the server. */
    private static final int SETTLE_TICKS = 3;
    /** Ticks to wait for the server to open a shulker we clicked. */
    private static final int OPEN_TIMEOUT_TICKS = 40;
    /** Ticks to wait for a shulker that was just placed to show up in the world. */
    private static final int PLACE_WATCH_TICKS = 20;

    private final SettingGroup sgGeneral = settings.getDefaultGroup();

    private final Setting<String> keyword = sgGeneral.add(new StringSetting.Builder()
        .name("name-keyword")
        .description("A shulker whose name has this in it (any case) is a gear shulker.")
        .defaultValue("Set")
        .build()
    );

    private final Setting<Boolean> wholeInventory = sgGeneral.add(new BoolSetting.Builder()
        .name("whole-inventory")
        .description("Packs everything you carry - armor, offhand, hotbar and inventory. Off: only the armor, totems and elytras.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> autoOpen = sgGeneral.add(new BoolSetting.Builder()
        .name("open-on-place")
        .description("Opens a gear shulker as soon as you place it, so it packs or unpacks right away.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> hideScreen = sgGeneral.add(new BoolSetting.Builder()
        .name("hide-screen")
        .description("Doesn't show the gear shulker's screen: click it and it packs or unpacks on its own, then closes.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> closeWhenDone = sgGeneral.add(new BoolSetting.Builder()
        .name("close-when-done")
        .description("Closes the shulker once everything is packed or unpacked (always, when the screen is hidden).")
        .defaultValue(true)
        .visible(() -> !hideScreen.get())
        .build()
    );

    private final Setting<Integer> delay = sgGeneral.add(new IntSetting.Builder()
        .name("delay")
        .description("Ticks between moving two items. 0 moves everything at once.")
        .defaultValue(1)
        .range(0, 20)
        .sliderRange(0, 10)
        .build()
    );

    /** A packed item: which shulker slot it went into, what it is, and where it came from. */
    private record Entry(int shulkerSlot, String item, int origin) {}

    /** The last layout packed into each gear shulker, by its name. */
    private final Map<String, List<Entry>> layouts = new HashMap<>();

    private final Deque<Runnable> steps = new ArrayDeque<>();
    private Runnable onDone;
    private int stepCooldown;

    /** The gear shulker last clicked or placed: where packing opens it again after taking the armor off. */
    private BlockPos shulkerPos;
    private BlockPos placing;
    private int placeWatch;
    /** Ticks left waiting for the server to open a shulker we clicked; 0 when not waiting. */
    private int openWait;
    /** The shulker screen already dealt with, so it isn't packed or unpacked twice. */
    private int handledSyncId = -1;
    /** A gear shulker opened without its screen: its handler's sync id (-1 when none) and its name. */
    private int hiddenSyncId = -1;
    private String hiddenName;
    /** Where gear shulkers have been opened: placed shulkers' names don't reach the client, so these are remembered. */
    private final Set<BlockPos> gearAt = new HashSet<>();
    /** Whether the gear shulker being placed is empty, so it's going to be packed. */
    private boolean placingEmpty;
    /** Set while the module itself clicks a shulker, so the click isn't taken for the player's. */
    private boolean ownOpen;
    private int settle;
    /** Armor taken off for packing: inventory index it's in now -> armor index it came from. */
    private final Map<Integer, Integer> stripped = new LinkedHashMap<>();
    /** The pieces themselves, by where they are worn. */
    private final Map<Integer, ItemStack> strippedItems = new HashMap<>();
    /** A packing or unpacking that closed the shulker to reach the armor, and goes on once it's open again. */
    private enum Resume { NONE, PACK, UNPACK }
    private Resume resume = Resume.NONE;
    /** The shulker being packed or unpacked, by name. */
    private String workingOn;
    /** What's been packed so far, across both openings. */
    private final List<Entry> packed = new ArrayList<>();
    /** Items unpacked / left in the shulker so far, across both openings. */
    private int unpacked, leftBehind;
    /** The player entity last ticked: a new one (rejoin, respawn) drops whatever was in progress. */
    private Object lastPlayer;
    /** The screen handler last seen open, so the log notes every change of screen once. */
    private int loggedSyncId = Integer.MIN_VALUE;

    public SetShulker() {
        super(OnFocusAddon.SURVIVAL, "set-shulker", "Gear shulker: place (or open) a shulker named \"Set\" and everything you carry is packed into it, armor first; place it again and everything goes back where it was.");
    }

    /** Always on: a toggle only ever turns it on. */
    @Override
    public void toggle() {
        if (!isActive()) super.toggle();
    }

    @Override
    public void onActivate() {
        reset();
    }

    private void reset() {
        if (busy() || !stripped.isEmpty()) log("Reset while busy: steps=%d onDone=%s resume=%s openWait=%d stripped=%s", steps.size(), onDone != null, resume, openWait, stripped);
        steps.clear();
        onDone = null;
        stepCooldown = 0;
        shulkerPos = null;
        placing = null;
        placeWatch = 0;
        openWait = 0;
        handledSyncId = -1;
        hiddenSyncId = -1;
        hiddenName = null;
        gearAt.clear();
        placingEmpty = false;
        settle = 0;
        workingOn = null;
        endWork();
    }

    /**
     * A gear shulker's screen is kept from showing: its handler is already the player's current one
     * (the client sets it before the screen), so the items still sync and can be clicked as usual.
     */
    @EventHandler
    private void onOpenScreen(OpenScreenEvent event) {
        if (!hideScreen.get() || mc.player == null) return;
        if (!(event.screen instanceof ShulkerBoxScreen screen) || !matches(screen.getTitle().getString())) return;
        ScreenHandler handler = screen.getScreenHandler();
        if (mc.player.currentScreenHandler != handler) {
            log("Gear shulker screen '%s' (sync %d) not hidden: the current handler is another one (sync %d)", screen.getTitle().getString(), handler.syncId, mc.player.currentScreenHandler.syncId);
            return;
        }
        log("Hiding gear shulker screen '%s' (sync %d)", screen.getTitle().getString(), handler.syncId);
        hiddenSyncId = handler.syncId;
        hiddenName = screen.getTitle().getString();
        event.cancel();
    }

    /** The name of the gear shulker open right now, shown or hidden; null if none is. */
    private String openShulker() {
        ScreenHandler handler = mc.player.currentScreenHandler;
        if (handler instanceof ShulkerBoxScreenHandler && handler.syncId == hiddenSyncId) return hiddenName;
        if (mc.currentScreen instanceof ShulkerBoxScreen s && s.getScreenHandler() == handler && matches(s.getTitle().getString())) return s.getTitle().getString();
        return null;
    }

    private boolean hidden() {
        return mc.player.currentScreenHandler.syncId == hiddenSyncId && hiddenSyncId != -1;
    }

    /** Closes the gear shulker if it's still open. */
    private void closeShulker() {
        if (mc.player.currentScreenHandler instanceof ShulkerBoxScreenHandler) {
            log("Closing the shulker (sync %d)", mc.player.currentScreenHandler.syncId);
            mc.player.closeHandledScreen();
        }
    }

    /** Closes whatever container is open, noting why. */
    private void closeFor(String why) {
        log("Closing screen (sync %d): %s", mc.player.currentScreenHandler.syncId, why);
        mc.player.closeHandledScreen();
    }

    @EventHandler
    private void onInteractBlock(InteractBlockEvent event) {
        if (mc.player == null || mc.world == null) return;
        BlockPos pos = event.result.getBlockPos();
        ItemStack held = mc.player.getStackInHand(event.hand);
        boolean placesInstead = mc.player.isSneaking() && !held.isEmpty();

        if (ownOpen) return;
        if (mc.world.getBlockState(pos).getBlock() instanceof ShulkerBoxBlock && !placesInstead) {
            // The shulker being worked on is opened by the module itself: a click of the player's
            // would open it a second time, and the packing in progress would break off
            if (busy() && pos.equals(shulkerPos)) {
                log("Player clicks shulker at %s while it's being worked on: ignored", pos.toShortString());
                event.cancel();
                return;
            }
            // Opening a shulker: remember where, in case packing has to close and reopen it
            shulkerPos = pos.toImmutable();
            boolean known = gearAt.contains(shulkerPos), canStrip = canStripFirst();
            log("Player clicks shulker at %s: known gear=%s busy=%s canStripFirst=%s", shulkerPos.toShortString(), known, busy(), canStrip);
            // A known gear shulker opened with armor on is most likely to be packed: the armor comes
            // off first, so it all goes in at one opening
            if (!busy() && known && canStrip) {
                event.cancel();
                stripThenOpen(shulkerPos);
            }
            return;
        }
        if (!autoOpen.get() || !isGearShulker(held)) return;
        placing = (mc.world.getBlockState(pos).isReplaceable() ? pos : pos.offset(event.result.getSide())).toImmutable();
        placingEmpty = isEmptyShulker(held);
        placeWatch = PLACE_WATCH_TICKS;
        log("Placing gear shulker '%s' at %s (hand %s, empty=%s)", held.getName().getString(), placing.toShortString(), event.hand, placingEmpty);
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        if (mc.player == null || mc.world == null || mc.interactionManager == null) return;
        if (mc.player != lastPlayer) {
            if (lastPlayer != null) log("New player entity (rejoin or respawn)");
            reset();
            lastPlayer = mc.player;
        }

        ScreenHandler current = mc.player.currentScreenHandler;
        if (current.syncId != loggedSyncId) {
            loggedSyncId = current.syncId;
            log("Screen now: %s (sync %d), shown=%s", current.getClass().getSimpleName(), current.syncId, mc.currentScreen == null ? "none" : mc.currentScreen.getClass().getSimpleName());
        }

        if (!steps.isEmpty() || onDone != null) {
            runSteps();
            return;
        }

        tickPlacing();

        String name = openShulker();
        if (name == null) {
            handledSyncId = -1;
            settle = 0;
            if (mc.player.currentScreenHandler.syncId != hiddenSyncId) hiddenSyncId = -1;
            // A shulker opened while waiting for ours, but not a gear one
            if (openWait > 0 && !stripped.isEmpty() && resume == Resume.NONE && mc.player.currentScreenHandler instanceof ShulkerBoxScreenHandler) {
                log("A shulker opened while waiting for ours, but it isn't a gear one");
                openFailed();
            } else if (openWait > 0 && --openWait == 0) {
                log("Timed out waiting %d ticks for the shulker at %s to open", OPEN_TIMEOUT_TICKS, shulkerPos == null ? "?" : shulkerPos.toShortString());
                openFailed();
            }
            return;
        }

        ScreenHandler handler = mc.player.currentScreenHandler;
        if (handler.syncId == handledSyncId) {
            // A hidden shulker is never left open once it's dealt with: nobody could see it to close it
            if (hidden()) closeShulker();
            return;
        }
        if (++settle < SETTLE_TICKS) return;
        handledSyncId = handler.syncId;
        settle = 0;
        openWait = 0;
        decide(handler, name);
    }

    // ---- Opening ----

    private void tickPlacing() {
        if (placeWatch <= 0) return;
        placeWatch--;
        if (mc.currentScreen != null || !(mc.world.getBlockState(placing).getBlock() instanceof ShulkerBoxBlock)) return;
        placeWatch = 0;
        boolean canStrip = canStripFirst();
        log("Placed shulker showed up at %s: empty=%s canStripFirst=%s", placing.toShortString(), placingEmpty, canStrip);
        // An empty one is going to be packed: take the armor off first, so it all goes in at one opening
        if (placingEmpty && canStrip) stripThenOpen(placing);
        else if (!open(placing)) log("Couldn't open it: out of reach");
    }

    /** True if armor is worn and there's a free inventory slot for every piece, plus room left to unpack into. */
    private boolean canStripFirst() {
        int worn = 0, free = 0;
        for (int a = ARMOR_FEET; a <= ARMOR_HEAD; a++) if (!inv(a).isEmpty()) worn++;
        for (int i = 0; i < 36; i++) if (inv(i).isEmpty()) free++;
        return worn > 0 && free >= worn;
    }

    /** Takes the armor off with no container open, then opens the shulker to pack it all at once. */
    private void stripThenOpen(BlockPos pos) {
        log("Taking the armor off before opening the shulker at %s. %s", pos.toShortString(), inventorySnapshot());
        shulkerPos = pos;
        for (int a = ARMOR_HEAD; a >= ARMOR_FEET; a--) {
            int armor = a;
            if (!inv(armor).isEmpty()) queue(0, () -> takeOff(armor));
        }
        onDone = () -> {
            if (!open(pos)) openFailed();
        };
    }

    /** Puts back on the armor taken off in advance, when the shulker turned out not to be packed. */
    private void putStrippedBack() {
        Map<Integer, Integer> back = new LinkedHashMap<>(stripped);
        log("Putting back on the armor taken off in advance: %s", back);
        stripped.clear();
        queueEquip(back);
    }

    private boolean open(BlockPos pos) {
        if (!mc.player.canInteractWithBlockAt(pos, 0)) {
            log("Can't open the shulker at %s: out of reach (player at %s)", pos.toShortString(), mc.player.getBlockPos().toShortString());
            return false;
        }
        log("Opening the shulker at %s (block %s)", pos.toShortString(), Registries.BLOCK.getId(mc.world.getBlockState(pos).getBlock()));
        shulkerPos = pos;
        ownOpen = true;
        try {
            mc.interactionManager.interactBlock(mc.player, Hand.MAIN_HAND, new BlockHitResult(Vec3d.ofCenter(pos), Direction.UP, pos, false));
        } finally {
            ownOpen = false;
        }
        openWait = OPEN_TIMEOUT_TICKS;
        return true;
    }

    private void openFailed() {
        log("Open failed: resume=%s stripped=%s packed=%d", resume, stripped, packed.size());
        openWait = 0;
        if (resume == Resume.NONE) {
            if (stripped.isEmpty()) return;
            // Not a gear shulker after all, or it didn't open: the armor goes back on
            if (shulkerPos != null) gearAt.remove(shulkerPos);
            if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) closeFor("not our gear shulker");
            warning("The gear shulker didn't open - putting the armor back on.");
            putStrippedBack();
            return;
        }
        if (resume == Resume.PACK) {
            savePacked();
            warning("Couldn't open the shulker again - the armor taken off is left in your inventory.");
        } else {
            warning("Couldn't open the shulker again - open it to unpack the rest.");
        }
        endWork();
    }

    // ---- Packing / unpacking ----

    private void decide(ScreenHandler handler, String name) {
        log("Gear shulker '%s' open (sync %d, hidden=%s) at %s: resume=%s workingOn=%s stripped=%s packed=%d layout=%s | settings: wholeInventory=%s hideScreen=%s closeWhenDone=%s delay=%d",
            name, handler.syncId, hidden(), shulkerPos == null ? "?" : shulkerPos.toShortString(), resume, workingOn, stripped, packed.size(),
            layouts.containsKey(name) ? layouts.get(name).size() + " entries" : "none",
            wholeInventory.get(), hideScreen.get(), closeWhenDone.get(), delay.get());
        log("  %s", inventorySnapshot());
        log("  %s", shulkerSnapshot(handler));
        findStripped();
        if (resume != Resume.NONE && !name.equals(workingOn)) {
            log("Different shulker than the one being worked on ('%s'): dropping the %s in progress", workingOn, resume);
            // A different shulker than the one being worked on: what was started there is dropped
            if (resume == Resume.PACK) savePacked();
            endWork();
        }
        if (resume == Resume.PACK) {
            pack(handler, name);
            return;
        }
        if (resume == Resume.UNPACK) {
            unpack(handler, name);
            return;
        }

        workingOn = name;
        if (shulkerPos != null) gearAt.add(shulkerPos);
        boolean empty = true;
        for (int s = 0; s < SHULKER_SLOTS && empty; s++) empty = !handler.getSlot(s).hasStack();
        if (empty) {
            log("Empty: packing");
            pack(handler, name);
            return;
        }
        if (!stripped.isEmpty() && canReopen()) {
            log("Not empty, but the armor was taken off for packing: putting it back on, then unpacking");
            // The armor came off for packing, but there's something to unpack: it goes back on first
            BlockPos pos = shulkerPos;
            resume = Resume.UNPACK;
            closeFor("putting the stripped armor back on");
            putStrippedBack();
            onDone = () -> {
                if (!open(pos)) openFailed();
            };
            return;
        }
        log("Not empty: unpacking%s", stripped.isEmpty() ? "" : " (armor stripped but can't reopen: " + stripped + ")");
        unpack(handler, name);
    }

    /**
     * Everything goes in, the armor first. With armor worn it takes two openings: first everything
     * else (the first slots left for the armor - this also frees inventory slots for it), then with
     * the shulker closed the armor comes off, and once it's open again the armor goes in.
     */
    private void pack(ScreenHandler handler, String name) {
        int sync = handler.syncId;
        if (resume == Resume.NONE) {
            List<Integer> worn = new ArrayList<>();
            for (int a = ARMOR_HEAD; a >= ARMOR_FEET; a--) if (!inv(a).isEmpty()) worn.add(a);
            // The gear's going away: a totem put back in the offhand meanwhile would only get in the way
            if (!worn.isEmpty() || !stripped.isEmpty() || !carried().isEmpty()) Modules.get().get(AutoTotem.class).followSetShulker(false);
            if (!worn.isEmpty() && canReopen()) {
                resume = Resume.PACK;
                List<int[]> first = carried();
                log("Pack, opening 1 of 2: %d carried items into slots from %d, then the worn armor %s with the shulker closed", first.size(), worn.size(), worn);
                for (int[] m : first) queue(sync, () -> packOne(handler, m[0], m[1], worn.size()));
                onDone = () -> {
                    BlockPos pos = shulkerPos;
                    closeFor("taking the worn armor off for packing");
                    for (int a : worn) queue(0, () -> takeOff(a));
                    onDone = () -> {
                        if (!open(pos)) openFailed();
                    };
                };
                return;
            }
            if (!worn.isEmpty()) warning("Don't know where this shulker is, so the worn armor stays on - place it or open it by hand.");
        }

        // The armor taken off (head first) into the first slots, then whatever is still carried
        List<int[]> moves = new ArrayList<>();
        stripped.entrySet().stream()
            .sorted((x, y) -> y.getValue() - x.getValue())
            .forEach(e -> moves.add(new int[] {e.getKey(), e.getValue()}));
        moves.addAll(carried());
        log("Pack: %d moves (stripped armor %s first, then carried) as [from->place]: %s", moves.size(), stripped, moves.stream().map(m -> m[0] + "->" + m[1]).toList());
        resume = Resume.NONE;
        // A stripped piece is forgotten only once it's in: if packing breaks off before, it goes back on
        for (int[] m : moves) queue(sync, () -> {
            packOne(handler, m[0], m[1], 0);
            if (stripped.get(m[0]) instanceof Integer armor && armor == m[1] && inv(m[0]).isEmpty()) stripped.remove(m[0]);
        });
        onDone = () -> finishPack(name);
    }

    /** What's carried to be packed, as {inventory index, place}: the offhand, then the hotbar and the inventory. */
    private List<int[]> carried() {
        List<int[]> moves = new ArrayList<>();
        ItemStack offhand = inv(OFFHAND);
        if (!offhand.isEmpty() && (wholeInventory.get() || offhand.isOf(Items.TOTEM_OF_UNDYING))) moves.add(new int[] {OFFHAND, OFFHAND});
        for (int i = 0; i < 36; i++) {
            ItemStack stack = inv(i);
            if (stack.isEmpty() || stripped.containsKey(i)) continue;
            if (wholeInventory.get() || stack.isOf(Items.TOTEM_OF_UNDYING) || stack.isOf(Items.ELYTRA)) moves.add(new int[] {i, i});
        }
        return moves;
    }

    private void finishPack(String name) {
        int left = carried().size();
        for (int a = ARMOR_FEET; a <= ARMOR_HEAD; a++) if (!inv(a).isEmpty()) left++;
        boolean any = !packed.isEmpty();
        log("Pack done: %d packed, %d left with the player", packed.size(), left);
        log("  layout saved [slot:item<-place]: %s", packed.stream().map(e -> e.shulkerSlot() + ":" + shortId(e.item()) + "<-" + e.origin()).toList());
        log("  %s", inventorySnapshot());
        log("  %s", shulkerSnapshot(mc.player.currentScreenHandler));
        if (any) info("Packed (highlight)%d(default) items into (highlight)%s(default).", packed.size(), name);
        if (left > 0) warning("%d items stayed with you: the shulker has 27 slots, and shulkers don't go in.", left);
        savePacked();
        endWork();
        if (hidden() || (any && closeWhenDone.get())) closeShulker();
    }

    private void savePacked() {
        if (packed.isEmpty() || workingOn == null) return;
        layouts.put(workingOn, new ArrayList<>(packed));
        Modules.get().save();
    }

    private void endWork() {
        resume = Resume.NONE;
        packed.clear();
        stripped.clear();
        unpacked = leftBehind = 0;
    }

    /** True while packing or unpacking is in progress, the shulker closed in between included. */
    public boolean busy() {
        return !steps.isEmpty() || onDone != null || resume != Resume.NONE || openWait > 0;
    }

    private boolean canReopen() {
        return shulkerPos != null && mc.player.canInteractWithBlockAt(shulkerPos, 0);
    }

    /** Takes one armor piece off into a free inventory slot (player screen, shulker closed). */
    private void takeOff(int armor) {
        if (inv(armor).isEmpty()) {
            log("Take off %d: nothing worn there", armor);
            return;
        }
        // On a high ping a slot just filled may look empty again for a moment: never the same one twice
        int free = freeSlot(stripped.keySet());
        if (free < 0) {
            log("Take off %d (%s): no free inventory slot", armor, describe(inv(armor)));
            return;
        }
        ScreenHandler handler = mc.player.playerScreenHandler;
        String item = describe(inv(armor));
        strippedItems.put(armor, inv(armor).copy());
        click(handler, armorSlotId(armor), 0, SlotActionType.PICKUP);
        // Curse of Binding: the server won't let it come off
        if (handler.getCursorStack().isEmpty()) {
            log("Take off %d (%s): nothing came onto the cursor (binding?)", armor, item);
            return;
        }
        click(handler, playerSlotId(handler, free), 0, SlotActionType.PICKUP);
        stripped.put(free, armor);
        log("Took off %d (%s) into slot %d; cursor now %s", armor, item, free, describe(handler.getCursorStack()));
    }

    /**
     * The armor taken off, looked up where it really is: opening a container brings every slot from the
     * server, and what was guessed before that may have been wrong on a high ping. A piece that is still
     * worn after all is no longer counted as taken off.
     */
    private void findStripped() {
        if (stripped.isEmpty()) return;
        Map<Integer, Integer> real = new LinkedHashMap<>();
        List<Map.Entry<Integer, Integer>> lost = new ArrayList<>();
        for (Map.Entry<Integer, Integer> e : stripped.entrySet()) {
            ItemStack piece = strippedItems.get(e.getValue());
            if (piece == null || ItemStack.areItemsAndComponentsEqual(inv(e.getKey()), piece)) real.put(e.getKey(), e.getValue());
            else lost.add(e);
        }
        for (Map.Entry<Integer, Integer> e : lost) {
            ItemStack piece = strippedItems.get(e.getValue());
            if (ItemStack.areItemsAndComponentsEqual(inv(e.getValue()), piece)) continue;
            for (int i = 0; i < 36; i++) {
                if (real.containsKey(i) || !ItemStack.areItemsAndComponentsEqual(inv(i), piece)) continue;
                real.put(i, e.getValue());
                break;
            }
        }
        if (!lost.isEmpty()) log("The armor taken off isn't where it was put: %s, really %s", stripped, real);
        stripped.clear();
        stripped.putAll(real);
    }

    /** Moves an item into the first free shulker slot from {@code start} on, remembering where it came from. */
    private void packOne(ScreenHandler handler, int from, int origin, int start) {
        ItemStack stack = inv(from);
        if (stack.isEmpty()) {
            log("Pack %d: slot is empty now", from);
            return;
        }
        int target = -1;
        for (int s = start; s < SHULKER_SLOTS && target < 0; s++) {
            Slot slot = handler.getSlot(s);
            if (!slot.hasStack() && slot.canInsert(stack)) target = s;
        }
        String desc = describe(stack);
        if (target < 0) {
            log("Pack %d (%s): no free shulker slot from %d on", from, desc, start);
            return;
        }

        String item = itemId(stack);
        if (from == OFFHAND) click(handler, target, OFFHAND, SlotActionType.SWAP);
        else {
            click(handler, playerSlotId(handler, from), 0, SlotActionType.PICKUP);
            click(handler, target, 0, SlotActionType.PICKUP);
        }
        packed.add(new Entry(target, item, origin));
        log("Packed %d (%s, place %d) -> shulker slot %d; now there: %s, left in %d: %s, cursor: %s",
            from, desc, origin, target, describe(handler.getSlot(target).getStack()), from, describe(inv(from)), describe(handler.getCursorStack()));
    }

    /**
     * Everything goes back to its remembered place; what has none goes to its natural place (armor
     * on, a totem in the offhand) or any free slot. The armor goes first: it's moved out, put on with
     * the shulker closed, and the rest unpacked once it's open again - so the slots it waits in are
     * free again for what was packed from there.
     */
    private void unpack(ScreenHandler handler, String name) {
        List<Entry> layout = layouts.getOrDefault(name, List.of());
        Set<Entry> used = new HashSet<>();
        List<int[]> toInventory = new ArrayList<>(), toOffhand = new ArrayList<>(), toArmor = new ArrayList<>(), anywhere = new ArrayList<>();
        Set<Integer> reserved = new HashSet<>();
        for (int s = 0; s < SHULKER_SLOTS; s++) {
            ItemStack stack = handler.getSlot(s).getStack();
            if (stack.isEmpty()) continue;
            Entry entry = find(layout, s, stack, used);
            if (entry != null) used.add(entry);
            int place = entry != null ? entry.origin() : fallbackPlace(stack);
            log("  plan: shulker slot %d (%s) -> place %d (%s)", s, describe(stack), place,
                entry == null ? "no layout entry, fallback" : entry.shulkerSlot() == s ? "remembered" : "remembered from slot " + entry.shulkerSlot());
            int[] move = {s, place};
            if (place < 0) anywhere.add(move);
            else if (place == OFFHAND) toOffhand.add(move);
            else if (place >= ARMOR_FEET) toArmor.add(move);
            else {
                toInventory.add(move);
                reserved.add(place);
            }
        }

        // Opened again after putting the armor on: what's left is counted afresh
        boolean again = resume == Resume.UNPACK;
        resume = Resume.NONE;
        if (again) leftBehind = 0;
        log("Unpack%s: %d to armor, %d to inventory, %d to offhand, %d anywhere; reserved places %s; layout has %d entries, %d matched",
            again ? " (2nd opening)" : "", toArmor.size(), toInventory.size(), toOffhand.size(), anywhere.size(), reserved, layout.size(), used.size());

        int sync = handler.syncId;
        Map<Integer, Integer> toEquip = new LinkedHashMap<>();
        for (int[] m : toArmor) queue(sync, () -> count(unpackArmor(handler, m[0], m[1], reserved, toEquip)));
        onDone = () -> {
            if (!toEquip.isEmpty() && !again && canReopen()) {
                BlockPos pos = shulkerPos;
                resume = Resume.UNPACK;
                log("Armor moved out %s: putting it on with the shulker closed, then reopening", toEquip);
                closeFor("putting the unpacked armor on");
                queueEquip(toEquip);
                onDone = () -> {
                    if (!open(pos)) openFailed();
                };
                return;
            }
            for (int[] m : toInventory) queue(sync, () -> count(unpackToInventory(handler, m[0], m[1], reserved)));
            for (int[] m : toOffhand) queue(sync, () -> count(unpackToOffhand(handler, m[0], reserved)));
            for (int[] m : anywhere) queue(sync, () -> count(unpackToInventory(handler, m[0], -1, reserved)));
            onDone = () -> {
                if (toEquip.isEmpty()) {
                    finishUnpack(name);
                    return;
                }
                // Armor is put on from the player's own screen
                closeFor("putting the unpacked armor on at the end (no reopen)");
                queueEquip(toEquip);
                onDone = () -> finishUnpack(name);
            };
        };
    }

    private void count(boolean moved) {
        if (moved) unpacked++;
        else leftBehind++;
    }

    private void queueEquip(Map<Integer, Integer> toEquip) {
        for (Map.Entry<Integer, Integer> e : toEquip.entrySet()) queue(0, () -> putOn(e.getKey(), e.getValue()));
    }

    private void finishUnpack(String name) {
        log("Unpack done: %d unpacked, %d left behind", unpacked, leftBehind);
        log("  %s", inventorySnapshot());
        if (mc.player.currentScreenHandler instanceof ShulkerBoxScreenHandler) log("  %s", shulkerSnapshot(mc.player.currentScreenHandler));
        if (unpacked > 0) info("Unpacked (highlight)%d(default) items from (highlight)%s(default).", unpacked, name);
        if (leftBehind > 0) warning("%d items stayed in the shulker: no room for them.", leftBehind);
        if (unpacked > 0) Modules.get().get(AutoTotem.class).followSetShulker(true);
        endWork();
        if (hidden() || closeWhenDone.get()) closeShulker();
    }

    /** Moves an item to its place in the inventory; a place of -1, or one that's taken, means any free slot. */
    private boolean unpackToInventory(ScreenHandler handler, int from, int place, Set<Integer> reserved) {
        if (!handler.getSlot(from).hasStack()) {
            log("Unpack slot %d: empty now", from);
            return false;
        }
        String desc = describe(handler.getSlot(from).getStack());
        int target = place >= 0 && inv(place).isEmpty() ? place : freeSlot(reserved);
        if (target < 0) target = freeSlot(Set.of());
        if (target < 0) {
            log("Unpack slot %d (%s): no free inventory slot", from, desc);
            return false;
        }
        if (place >= 0 && target != place) log("Unpack slot %d (%s): its place %d is taken by %s, going to %d instead", from, desc, place, describe(inv(place)), target);
        click(handler, from, 0, SlotActionType.PICKUP);
        click(handler, playerSlotId(handler, target), 0, SlotActionType.PICKUP);
        log("Unpacked slot %d (%s) -> %d; now there: %s, left in shulker: %s, cursor: %s",
            from, desc, target, describe(inv(target)), describe(handler.getSlot(from).getStack()), describe(handler.getCursorStack()));
        return true;
    }

    private boolean unpackToOffhand(ScreenHandler handler, int from, Set<Integer> reserved) {
        if (!handler.getSlot(from).hasStack()) {
            log("Unpack slot %d to offhand: empty now", from);
            return false;
        }
        if (inv(OFFHAND).isEmpty()) {
            String desc = describe(handler.getSlot(from).getStack());
            click(handler, from, OFFHAND, SlotActionType.SWAP);
            log("Unpacked slot %d (%s) -> offhand; offhand now: %s", from, desc, describe(inv(OFFHAND)));
            return true;
        }
        log("Unpack slot %d to offhand: offhand holds %s, going to the inventory", from, describe(inv(OFFHAND)));
        return unpackToInventory(handler, from, -1, reserved);
    }

    /** Moves an armor piece to a free inventory slot, to be put on once the shulker is closed. */
    private boolean unpackArmor(ScreenHandler handler, int from, int armor, Set<Integer> reserved, Map<Integer, Integer> toEquip) {
        // Already wearing something there: leave it in the shulker rather than swap gear around
        if (!handler.getSlot(from).hasStack() || !inv(armor).isEmpty() || toEquip.containsValue(armor)) {
            log("Unpack armor slot %d -> %d: skipped (shulker slot has item=%s, already worn there=%s, already planned=%s)",
                from, armor, handler.getSlot(from).hasStack(), describe(inv(armor)), toEquip.containsValue(armor));
            return false;
        }
        Set<Integer> taken = new HashSet<>(reserved);
        taken.addAll(toEquip.keySet());
        int free = freeSlot(taken);
        // Only remembered places are free: one can wait there, it's free again once the armor is on
        if (free < 0) free = freeSlot(toEquip.keySet());
        if (free < 0) {
            log("Unpack armor slot %d -> %d: no free inventory slot to wait in", from, armor);
            return false;
        }
        String desc = describe(handler.getSlot(from).getStack());
        click(handler, from, 0, SlotActionType.PICKUP);
        click(handler, playerSlotId(handler, free), 0, SlotActionType.PICKUP);
        toEquip.put(free, armor);
        log("Unpacked armor slot %d (%s) -> waits in %d for %d; now there: %s, cursor: %s", from, desc, free, armor, describe(inv(free)), describe(handler.getCursorStack()));
        return true;
    }

    private void putOn(int from, int armor) {
        ScreenHandler handler = mc.player.playerScreenHandler;
        if (inv(from).isEmpty() || !inv(armor).isEmpty()) {
            log("Put on %d -> %d: skipped (in %d: %s, worn: %s)", from, armor, from, describe(inv(from)), describe(inv(armor)));
            return;
        }
        String desc = describe(inv(from));
        click(handler, playerSlotId(handler, from), 0, SlotActionType.PICKUP);
        click(handler, armorSlotId(armor), 0, SlotActionType.PICKUP);
        // Not wearable there after all: put it back
        boolean refused = !handler.getCursorStack().isEmpty();
        if (refused) click(handler, playerSlotId(handler, from), 0, SlotActionType.PICKUP);
        log("Put on %d (%s) -> %d: %s; worn now: %s", from, desc, armor, refused ? "not wearable there, put back" : "ok", describe(inv(armor)));
    }

    // ---- Steps ----

    /** Queues a step that only runs while the screen with this sync id is open and the cursor is empty. */
    private void queue(int syncId, Runnable step) {
        steps.add(() -> {
            ScreenHandler handler = mc.player.currentScreenHandler;
            if (handler.syncId != syncId || !handler.getCursorStack().isEmpty()) {
                abort("expected screen sync %d, open is %s sync %d; cursor holds %s".formatted(
                    syncId, handler.getClass().getSimpleName(), handler.syncId, describe(handler.getCursorStack())));
                return;
            }
            step.run();
        });
    }

    private void runSteps() {
        if (stepCooldown > 0) {
            stepCooldown--;
            return;
        }
        do {
            Runnable step = steps.poll();
            if (step != null) step.run();
        } while (delay.get() == 0 && !steps.isEmpty());
        stepCooldown = delay.get();
        if (steps.isEmpty() && onDone != null) {
            Runnable done = onDone;
            onDone = null;
            done.run();
        }
    }

    private void abort(String why) {
        log("Aborting (%d steps left, resume=%s, stripped=%s, packed=%d): %s", steps.size(), resume, stripped, packed.size(), why);
        log("  %s", inventorySnapshot());
        steps.clear();
        onDone = null;
        savePacked();
        // Armor taken off but not packed yet goes back on, so it isn't packed later as plain items
        Map<Integer, Integer> back = new LinkedHashMap<>(stripped);
        warning(back.isEmpty() ? "Interrupted - the screen closed or an item is on the cursor." : "Interrupted - putting the armor taken off back on.");
        endWork();
        if (back.isEmpty()) {
            if (hidden()) closeShulker();
            return;
        }
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) closeFor("putting the stripped armor back on after the interruption");
        stripped.putAll(back);
        putStrippedBack();
    }

    // ---- Helpers ----

    private boolean isGearShulker(ItemStack stack) {
        if (!(stack.getItem() instanceof BlockItem item) || !(item.getBlock() instanceof ShulkerBoxBlock)) return false;
        Text name = stack.get(DataComponentTypes.CUSTOM_NAME);
        return name != null && matches(name.getString());
    }

    private static boolean isEmptyShulker(ItemStack stack) {
        ContainerComponent contents = stack.get(DataComponentTypes.CONTAINER);
        return contents == null || contents.streamNonEmpty().findAny().isEmpty();
    }

    private boolean matches(String name) {
        String key = keyword.get().trim();
        return !key.isEmpty() && name.toLowerCase().contains(key.toLowerCase());
    }

    /** The remembered entry for this item: the one packed into this very slot, else any other of the same item. */
    private static Entry find(List<Entry> layout, int slot, ItemStack stack, Set<Entry> used) {
        String item = itemId(stack);
        Entry other = null;
        for (Entry e : layout) {
            if (used.contains(e) || !e.item().equals(item)) continue;
            if (e.shulkerSlot() == slot) return e;
            if (other == null) other = e;
        }
        return other;
    }

    /** Where an item with nothing remembered goes: armor on, the totem in the offhand; -1 if it's not gear. */
    private static int fallbackPlace(ItemStack stack) {
        if (stack.isOf(Items.TOTEM_OF_UNDYING)) return OFFHAND;
        EquippableComponent equippable = stack.get(DataComponentTypes.EQUIPPABLE);
        if (equippable != null && equippable.slot().getType() == EquipmentSlot.Type.HUMANOID_ARMOR) return ARMOR_FEET + equippable.slot().getEntitySlotId();
        return -1;
    }

    private ItemStack inv(int index) {
        return mc.player.getInventory().getStack(index);
    }

    /** An empty inventory slot, the main inventory before the hotbar; -1 if there's none. */
    private int freeSlot(Set<Integer> excluded) {
        for (int i = 9; i < 36; i++) if (inv(i).isEmpty() && !excluded.contains(i)) return i;
        for (int i = 0; i < 9; i++) if (inv(i).isEmpty() && !excluded.contains(i)) return i;
        return -1;
    }

    /** The screen slot showing this player inventory index (0-35). */
    private int playerSlotId(ScreenHandler handler, int index) {
        for (Slot slot : handler.slots) if (slot.inventory == mc.player.getInventory() && slot.getIndex() == index) return slot.id;
        throw new IllegalStateException("No slot for inventory index " + index);
    }

    /** The player screen's slot for an armor index: 5 head, 6 chest, 7 legs, 8 feet. */
    private static int armorSlotId(int armor) {
        return 8 - (armor - ARMOR_FEET);
    }

    private void click(ScreenHandler handler, int slotId, int button, SlotActionType action) {
        InventoryLock.claim(this, InventoryLock.GEAR); // the others wait out the tick; its own steps never stop halfway
        mc.interactionManager.clickSlot(handler.syncId, slotId, button, action, mc.player);
    }

    private static String itemId(ItemStack stack) {
        return Registries.ITEM.getId(stack.getItem()).toString();
    }

    // ---- Logging ----

    private void log(String message, Object... args) {
        FILE_LOG.info(args.length == 0 ? message : message.formatted(args));
    }

    @Override
    public void info(String message, Object... args) {
        super.info(message, args);
        FILE_LOG.info("CHAT: " + message.formatted(args));
    }

    @Override
    public void warning(String message, Object... args) {
        super.warning(message, args);
        FILE_LOG.warn("CHAT: " + message.formatted(args));
    }

    private static String shortId(String id) {
        return id.startsWith("minecraft:") ? id.substring("minecraft:".length()) : id;
    }

    /** An item as "diamond_chestplate", with its count and custom name when it has them; "-" for nothing. */
    private static String describe(ItemStack stack) {
        if (stack.isEmpty()) return "-";
        StringBuilder s = new StringBuilder(shortId(itemId(stack)));
        if (stack.getCount() > 1) s.append('x').append(stack.getCount());
        Text name = stack.get(DataComponentTypes.CUSTOM_NAME);
        if (name != null) s.append("\"").append(name.getString()).append('"');
        return s.toString();
    }

    /** Every non-empty player slot as index=item, armor and offhand included. */
    private String inventorySnapshot() {
        StringBuilder s = new StringBuilder("inventory:");
        for (int i = 0; i <= OFFHAND; i++) {
            ItemStack stack = inv(i);
            if (!stack.isEmpty()) s.append(' ').append(i).append('=').append(describe(stack));
        }
        return s.toString();
    }

    /** Every non-empty slot of the open shulker as slot=item. */
    private static String shulkerSnapshot(ScreenHandler handler) {
        if (!(handler instanceof ShulkerBoxScreenHandler)) return "shulker: not open (" + handler.getClass().getSimpleName() + ")";
        StringBuilder s = new StringBuilder("shulker:");
        for (int i = 0; i < SHULKER_SLOTS; i++) {
            ItemStack stack = handler.getSlot(i).getStack();
            if (!stack.isEmpty()) s.append(' ').append(i).append('=').append(describe(stack));
        }
        return s.toString();
    }

    // ---- Saving ----

    @Override
    public NbtCompound toTag() {
        NbtCompound tag = super.toTag();
        if (tag == null) return null;
        NbtCompound all = new NbtCompound();
        for (Map.Entry<String, List<Entry>> e : layouts.entrySet()) {
            NbtList list = new NbtList();
            for (Entry entry : e.getValue()) {
                NbtCompound c = new NbtCompound();
                c.putInt("slot", entry.shulkerSlot());
                c.putString("item", entry.item());
                c.putInt("from", entry.origin());
                list.add(c);
            }
            all.put(e.getKey(), list);
        }
        tag.put("layouts", all);
        return tag;
    }

    @Override
    public SetShulker fromTag(NbtCompound tag) {
        layouts.clear();
        NbtCompound all = tag.getCompound("layouts");
        for (String name : all.getKeys()) {
            List<Entry> layout = new ArrayList<>();
            NbtList list = all.getList(name, NbtElement.COMPOUND_TYPE);
            for (int i = 0; i < list.size(); i++) {
                NbtCompound c = list.getCompound(i);
                layout.add(new Entry(c.getInt("slot"), c.getString("item"), c.getInt("from")));
            }
            layouts.put(name, layout);
        }
        super.fromTag(tag);
        return this;
    }
}
