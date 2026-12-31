package dev.onfocus.addon.modules;

import dev.onfocus.addon.ui.Readiness;
import dev.onfocus.addon.CursorGuard;
import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.hud.ModuleStatus;
import dev.onfocus.addon.work.Hands;
import dev.onfocus.addon.mixin.BlockItemInvoker;
import fi.dy.masa.litematica.data.DataManager;
import fi.dy.masa.litematica.world.SchematicWorldHandler;
import meteordevelopment.meteorclient.events.entity.player.SendMovementPacketsEvent;
import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.DoubleSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.world.BlockUtils;
import meteordevelopment.orbit.EventHandler;
import meteordevelopment.orbit.EventPriority;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.block.AbstractRedstoneGateBlock;
import net.minecraft.block.BedBlock;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.CakeBlock;
import net.minecraft.block.CandleCakeBlock;
import net.minecraft.block.ComposterBlock;
import net.minecraft.block.DoorBlock;
import net.minecraft.block.DragonEggBlock;
import net.minecraft.block.Blocks;
import net.minecraft.block.ConnectingBlock;
import net.minecraft.block.FallingBlock;
import net.minecraft.block.FenceGateBlock;
import net.minecraft.block.HorizontalConnectingBlock;
import net.minecraft.block.TrapdoorBlock;
import net.minecraft.block.TripwireBlock;
import net.minecraft.block.WallBlock;
import net.minecraft.block.enums.SlabType;
import net.minecraft.state.property.IntProperty;
import net.minecraft.state.property.Properties;
import net.minecraft.state.property.Property;
import net.minecraft.block.LeverBlock;
import net.minecraft.block.RespawnAnchorBlock;
import net.minecraft.block.ShapeContext;
import net.minecraft.block.TallPlantBlock;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.component.type.BlockStateComponent;
import net.minecraft.item.BlockItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemPlacementContext;
import net.minecraft.item.ItemStack;
import net.minecraft.network.packet.s2c.play.BlockUpdateS2CPacket;
import net.minecraft.network.packet.s2c.play.ChunkDeltaUpdateS2CPacket;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.util.ActionResult;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.BlockView;
import net.minecraft.world.RaycastContext;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

/** Builds the nearby part of a Litematica placement using normal block interactions. */
public class SchematicPrinter extends Module implements ModuleStatus.Source, Readiness {
    private static final double[] FACE_SAMPLES = {0.5, 0.2, 0.8};
    private static final double FACE_EPSILON = 0.001;
    private static final int SEARCH_INTERVAL = 2;
    private static final int MAX_CONSECUTIVE_TIMEOUTS = 3;
    private static final int ROTATION_PRIORITY = 0;
    private static final int REJECT_BACKOFF_TICKS = 100;
    /** Ticks a just-answered spot is left alone, so the server's late copy of the old block can't trigger a second click. */
    private static final int SETTLE_TICKS = 10;
    /** A hotbar slot filled from the inventory this recently is the last one to give up its block again. */
    private static final int FRESH_TICKS = 40;
    private static final long LOG_INTERVAL_NANOS = TimeUnit.SECONDS.toNanos(10);
    private static final ModuleLog LOG = new ModuleLog("schematic-printer", "SchematicPrinter");
    /** Facing is accepted only if it holds this far around the aim too, so the server's rounding can't turn the block. */
    private static final float ANGLE_MARGIN = 2.0f;
    /** Likewise for the clicked point: how far it may move along the face without changing the placed half. */
    private static final double HIT_MARGIN = 0.05;
    /**
     * Properties the placement doesn't decide: neighbours, power, water or later clicks set them. They are left out
     * when the placed block is compared with the schematic, or a fence would wait forever for the fence next to it.
     */
    private static final Set<Property<?>> NOT_PLACED = Set.of(
        Properties.STAIR_SHAPE, Properties.RAIL_SHAPE, Properties.STRAIGHT_RAIL_SHAPE,
        Properties.NORTH_WALL_SHAPE, Properties.EAST_WALL_SHAPE, Properties.SOUTH_WALL_SHAPE, Properties.WEST_WALL_SHAPE,
        Properties.NORTH_WIRE_CONNECTION, Properties.EAST_WIRE_CONNECTION, Properties.SOUTH_WIRE_CONNECTION, Properties.WEST_WIRE_CONNECTION,
        Properties.POWER, Properties.POWERED, Properties.WATERLOGGED, Properties.LIT, Properties.OPEN, Properties.IN_WALL,
        Properties.DISTANCE_1_7, Properties.DISTANCE_0_7, Properties.PERSISTENT, Properties.SNOWY, Properties.CHEST_TYPE,
        Properties.NOTE, Properties.INSTRUMENT, Properties.ATTACHED, Properties.DISARMED, Properties.TRIGGERED,
        Properties.ENABLED, Properties.EXTENDED, Properties.OCCUPIED, Properties.UNSTABLE, Properties.INVERTED);
    /** How many of one item stand in the spot; one click adds one. Lit candles are placed unlit: LIT is not compared. */
    private static final List<IntProperty> COUNTS = List.of(Properties.CANDLES, Properties.PICKLES, Properties.EGGS, Properties.LAYERS);
    /** Connection sides of fences, panes, walls, chorus plants and tripwire: set by the neighbours. */
    private static final Set<Property<?>> CONNECTIONS = Set.of(
        Properties.NORTH, Properties.EAST, Properties.SOUTH, Properties.WEST, Properties.UP, Properties.DOWN);

    private final SettingGroup general = settings.getDefaultGroup();
    private final Setting<Double> range = general.add(new DoubleSetting.Builder()
        .name("range").description("Maximum reach, capped by the player's actual interaction range.")
        .defaultValue(4.25).min(1).max(6).sliderRange(1, 6).build());
    private final Setting<Integer> placeDelay = general.add(new IntSetting.Builder()
        .name("place-delay").description("Minimum ticks between block interactions.")
        .defaultValue(4).range(1, 40).sliderRange(1, 20).build());
    private final Setting<Integer> confirmationTimeout = general.add(new IntSetting.Builder()
        .name("confirmation-timeout").description("Ticks to wait for the placed block state from the server.")
        .defaultValue(30).range(5, 200).sliderRange(5, 80).build());
    private final Setting<Integer> retryDelay = general.add(new IntSetting.Builder()
        .name("retry-delay").description("Ticks before trying a position again after a failed placement.")
        .defaultValue(80).range(20, 600).sliderRange(20, 200).build());
    private final Setting<Integer> inFlight = general.add(new IntSetting.Builder()
        .name("in-flight").description("Placements that may wait for the server's answer at once. 1 waits for every block; "
            + "2-3 keep placing one block per tick while the answers travel. Drops to 1 for a while when the server rejects a placement.")
        .defaultValue(1).range(1, 4).sliderRange(1, 4).build());
    private final Setting<Boolean> autoAim = general.add(new BoolSetting.Builder()
        .name("auto-aim").description("Aims at the placement face on the server while leaving your camera free. With this off, aim at the support yourself.")
        .defaultValue(true).build());
    private final Setting<Boolean> autoSwitch = general.add(new BoolSetting.Builder()
        .name("auto-switch").description("Selects building blocks from the hotbar and keeps the selected slot.")
        .defaultValue(true).build());
    private final Setting<Boolean> fromInventory = general.add(new BoolSetting.Builder()
        .name("from-inventory").description("Brings building blocks that are not on the hotbar from the main inventory, "
            + "into an empty hotbar slot or in place of a block not needed in reach. Needs auto-switch.")
        .defaultValue(true).visible(autoSwitch::get).build());
    private final Setting<Boolean> airPlace = general.add(new BoolSetting.Builder()
        .name("air-place").description("Places blocks that have no neighbour to click on by clicking the empty spot itself. "
            + "Used only when no support is in reach; needs auto-aim. Strict anti-cheats may refuse it.")
        .defaultValue(true).build());
    private final Setting<Boolean> diagnosticLogging = general.add(new BoolSetting.Builder()
        .name("diagnostic-logging").description("Logs search costs, rotation delays and server confirmations every 10 seconds.")
        .defaultValue(true).build());

    /** toggle: the block is already there and only needs a click to open or close it like the schematic. */
    private record Target(BlockPos pos, BlockState state, int slot, boolean toggle) {
        Target(BlockPos pos, BlockState state, int slot) {
            this(pos, state, slot, false);
        }
    }
    /** airHit is the click on the empty target spot itself, or null for a click on a neighbouring support. */
    private record Placement(Target target, float yaw, float pitch, BlockHitResult airHit) {}
    private record Schematic(BlockView blocks, Predicate<BlockPos> inLayer) {}
    private record Tuning(double reach, double range, int delay, int timeout, int retry, int inFlight, boolean autoAim, boolean autoSwitch, boolean fromInventory, boolean airPlace) {
        @Override
        public String toString() {
            return String.format(Locale.ROOT, "reach=%.2f/%.2f delay=%dt timeout=%dt retry=%dt inFlight=%d autoAim=%s autoSwitch=%s fromInventory=%s airPlace=%s",
                reach, range, delay, timeout, retry, inFlight, autoAim, autoSwitch, fromInventory, airPlace);
        }
    }

    private static final class Attempt {
        final Target target;
        /** What the client had in the spot before the click: a reply equal to it may be an old update, not the answer. */
        final BlockState before;
        final long expires;
        final long sentAt;
        volatile BlockState otherReply;

        Attempt(Target target, BlockState before, long expires) {
            this.target = target;
            this.before = before;
            this.expires = expires;
            this.sentAt = System.nanoTime();
        }
    }

    private record Settling(Target target, long until) {}
    /**
     * Spots answered a moment ago. At the end of its tick the server sends every changed block again, and that copy can
     * arrive after the next click: the client briefly shows the old block. Acting on it again would add a second candle,
     * or put the block into the next spot when the server's spot is already full. The spot is left alone meanwhile.
     */
    private final Map<BlockPos, Settling> settling = new ConcurrentHashMap<>();

    private final Map<BlockPos, Long> retryAt = new HashMap<>();
    /** Blocks the last search wanted in reach: these keep their hotbar slots when one is freed for the inventory. */
    private final Set<Item> wantedItems = new HashSet<>();
    /** The tick each hotbar slot last received a block from the main inventory. */
    private final long[] fetchedAt = new long[9];
    private ClientWorld world;
    private Target switchedTarget;
    private Placement rotating;
    private final List<Attempt> pending = new CopyOnWriteArrayList<>();
    private long backoffUntil;
    private long tick;
    private long nextSearch;
    private long nextPlace;
    private int confirmed;
    private int consecutiveTimeouts;
    private Diagnostics diagnostics;
    private long rotationRequestedAt;

    public SchematicPrinter() {
        super(OnFocusAddon.WORK, "schematic-printer", "Places nearby blocks from an enabled Litematica placement.");
    }

    @Override
    public List<Check> readiness() {
        FabricLoader loader = FabricLoader.getInstance();
        return List.of(Check.need(loader.isModLoaded("litematica") && loader.isModLoaded("malilib"), "Litematica is installed", "Install Litematica and MaLiLib"));
    }

    @Override
    public void onActivate() {
        if (!FabricLoader.getInstance().isModLoaded("litematica") || !FabricLoader.getInstance().isModLoaded("malilib")) {
            error("Install Litematica and MaLiLib to use the schematic printer.");
            toggle();
            return;
        }
        reset();
    }

    @Override
    public void onDeactivate() {
        finishDiagnostics("disabled", System.nanoTime());
        reset();
    }

    @Override
    public ModuleStatus status() {
        if (mc.player == null) return null;
        String pause = mc.currentScreen != null ? "a screen is open" : Hands.pauseReason();
        return new ModuleStatus(confirmed + " placed", -1, pause);
    }

    @Override
    public String getInfoString() {
        return pending.isEmpty() ? Integer.toString(confirmed) : confirmed + " / " + pending.size();
    }

    private void reset() {
        world = mc.world;
        pending.clear();
        settling.clear();
        switchedTarget = null;
        rotating = null;
        retryAt.clear();
        wantedItems.clear();
        Arrays.fill(fetchedAt, -FRESH_TICKS);
        tick = nextPlace = nextSearch = backoffUntil = 0;
        confirmed = 0;
        consecutiveTimeouts = 0;
    }

    @EventHandler
    private void tickPrinter(TickEvent.Pre event) {
        if (world != mc.world) {
            finishDiagnostics("world changed", System.nanoTime());
            reset();
        }
        if (world == null || mc.player == null || mc.interactionManager == null) return;
        tick++;
        tickDiagnostics();
        settling.values().removeIf(entry -> entry.until() <= tick);
        for (Attempt attempt : pending) {
            if (tick < attempt.expires) continue;
            pending.remove(attempt);
            if (diagnostics != null) diagnostics.timeout(attempt);
            retryAt.put(attempt.target.pos(), tick + retryDelay.get());
            // A click into a block already there (a trapdoor, a slab, a candle) whose answer never differed from the old
            // state: the server refused it quietly. That says nothing about the connection, so it doesn't count below.
            if (!attempt.before.isAir()) continue;
            // Placements sent back to back time out together on one lag spike: allow one extra miss per slot.
            if (++consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS + inFlight.get() - 1) {
                warning("The server did not confirm several placements in a row. Check build permissions, reach and connection.");
                toggle();
                return;
            }
        }
        if (pending.size() >= inFlightLimit()) {
            if (diagnostics != null) diagnostics.serverWaitTicks++;
            return;
        }

        if (!canPrint()) {
            if (diagnostics != null) diagnostics.pausedTicks++;
            switchedTarget = null;
            rotating = null;
        }
    }

    @EventHandler(priority = EventPriority.HIGH)
    private void onMovement(SendMovementPacketsEvent.Pre event) {
        // The player has moved this tick and Meteor hasn't yet selected the outgoing look.
        if (autoAim.get()) printNext();
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        if (!autoAim.get()) printNext();
    }

    private void printNext() {
        if (!canPrint() || pending.size() >= inFlightLimit()) return;
        if (rotating != null) {
            if (diagnostics != null) diagnostics.rotationWaitTicks++;
            return;
        }
        if (tick < nextPlace || tick < nextSearch) {
            if (diagnostics != null && tick < nextPlace) diagnostics.placeDelayTicks++;
            return;
        }
        Schematic schematic = LitematicaAccess.current();
        if (schematic == null) {
            if (diagnostics != null) diagnostics.noSchematic++;
            switchedTarget = null;
            nextSearch = tick + SEARCH_INTERVAL;
            return;
        }

        retryAt.values().removeIf(until -> until <= tick);
        long searchStarted = diagnostics == null ? 0 : System.nanoTime();
        double reach = reach();
        Target preferred = switchedTarget;
        switchedTarget = null;
        Placement placement = null;
        if (autoAim.get() && preferred != null && isCurrentTarget(preferred, schematic)) {
            Vec3d eye = mc.player.getEyePos();
            placement = aimAtSupport(preferred, eye, reach);
            if (placement == null && airPlace.get()) placement = aimInAir(preferred, eye, reach);
        }
        if (placement == null) placement = findPlacement(schematic, reach);
        if (diagnostics != null) diagnostics.search.record(System.nanoTime() - searchStarted);
        if (placement == null) {
            if (diagnostics != null) diagnostics.emptySearches++;
            nextSearch = tick + SEARCH_INTERVAL;
            return;
        }

        Target target = placement.target();
        // A toggle needs no slot: any held item opens a trapdoor or gate while the player stands.
        if (!target.toggle() && target.slot() >= 9) {
            fetchFromInventory(target);
            return;
        }
        if (!target.toggle() && mc.player.getInventory().selectedSlot != target.slot()) {
            if (!InventoryLock.claim(this, InventoryLock.WORK)) return; // another module is using the inventory: next tick
            if (InvUtils.swap(target.slot(), false)) {
                switchedTarget = target;
                nextPlace = tick + 1;
                if (diagnostics != null) diagnostics.slotSwaps++;
            }
            return;
        }

        if (!autoAim.get()) {
            tryPlace(target, schematic, reach, null);
            return;
        }

        Placement aimed = placement;
        rotating = aimed;
        rotationRequestedAt = System.nanoTime();
        Rotations.rotate(aimed.yaw(), aimed.pitch(), ROTATION_PRIORITY, false, () -> placeAfterRotation(aimed));
    }

    /**
     * Brings the target's block from the main inventory to the hotbar with a hotbar swap (no cursor), then
     * selects it. The slot it lands in gives up an empty space first, then a block not needed in reach.
     */
    private void fetchFromInventory(Target target) {
        int hotbar = hotbarSlotForFetch();
        if (hotbar < 0) {
            if (diagnostics != null) diagnostics.noFreeHotbar++;
            retryAt.put(target.pos(), tick + retryDelay.get());
            return;
        }
        // Another module (Meteor's Auto Replenish, for one) clicked this tick, or something is on the cursor: our swap
        // would work from the same guess of the slots and could leave a stack on the cursor. Next tick.
        if (CursorGuard.clickedThisTick() || !mc.player.playerScreenHandler.getCursorStack().isEmpty()) {
            if (diagnostics != null) diagnostics.fetchWaits++;
            return;
        }
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return; // another module is using the inventory: next tick
        // Main inventory slots 9-35 have the same ids in the player's screen handler; the button is the hotbar slot.
        mc.interactionManager.clickSlot(mc.player.playerScreenHandler.syncId, target.slot(), hotbar, SlotActionType.SWAP, mc.player);
        InvUtils.swap(hotbar, false);
        fetchedAt[hotbar] = tick;
        switchedTarget = new Target(target.pos(), target.state(), hotbar);
        nextPlace = tick + 1;
        if (diagnostics != null) diagnostics.inventoryFetches++;
    }

    private int hotbarSlotForFetch() {
        for (int slot = 0; slot < 9; slot++) if (stack(slot).isEmpty()) return slot;
        // Tools, weapons, food and totems stay; only building blocks make room. Best a block not needed in reach and
        // not just brought in: swapping out what came a moment ago only sends it back and forth.
        int best = -1, bestRank = Integer.MAX_VALUE;
        for (int slot = 0; slot < 9; slot++) {
            Item item = stack(slot).getItem();
            if (!(item instanceof BlockItem)) continue;
            int rank = (wantedItems.contains(item) ? 2 : 0) + (tick - fetchedAt[slot] < FRESH_TICKS ? 1 : 0);
            if (rank < bestRank) {
                best = slot;
                bestRank = rank;
            }
        }
        return best;
    }

    private boolean canPrint() {
        return isActive() && world != null && world == mc.world && mc.player != null && mc.interactionManager != null
            && mc.currentScreen == null && mc.getCameraEntity() == mc.player && !mc.player.hasVehicle()
            && mc.player.isAlive() && !mc.player.isUsingItem() && mc.player.getAbilities().allowModifyWorld
            && !mc.player.isSpectator() && !mc.options.attackKey.isPressed() && !mc.options.useKey.isPressed();
    }

    private int inFlightLimit() {
        return tick < backoffUntil ? 1 : inFlight.get();
    }

    private boolean isPending(BlockPos pos) {
        for (Attempt attempt : pending) if (attempt.target.pos().equals(pos)) return true;
        return false;
    }

    private double reach() {
        return Math.min(range.get(), mc.player.getBlockInteractionRange());
    }

    private void placeAfterRotation(Placement placement) {
        if (rotating != placement) return;
        rotating = null;
        if (diagnostics != null) diagnostics.rotation.record(System.nanoTime() - rotationRequestedAt);
        if (!autoAim.get() || !canPrint()) return;

        Schematic schematic = LitematicaAccess.current();
        if (schematic == null) return;

        // Meteor has sent the look. Use it for the client raycast and vanilla placement prediction
        // too, including when another module's rotation ran first and Meteor left our view alone.
        var player = mc.player;
        float yaw = player.getYaw(), pitch = player.getPitch();
        try {
            player.setYaw(placement.yaw());
            player.setPitch(placement.pitch());
            tryPlace(placement.target(), schematic, reach(), placement.airHit());
        } finally {
            player.setYaw(yaw);
            player.setPitch(pitch);
        }
    }

    private Placement findPlacement(Schematic schematic, double reach) {
        Map<Item, Integer> slots = hotbarSlots();
        // An empty hotbar still leaves trapdoors and gates to open or close.
        if (slots.isEmpty() && diagnostics != null) diagnostics.emptyHotbar++;
        if (!autoAim.get()) {
            if (diagnostics != null) diagnostics.raycasts++;
            BlockHitResult hit = (BlockHitResult) mc.player.raycast(reach, 1, false);
            if (hit.getType() != HitResult.Type.BLOCK) return null;
            Target toggle = toggleAt(schematic, hit.getBlockPos());
            if (toggle != null) return new Placement(toggle, mc.player.getYaw(), mc.player.getPitch(), null);
            Target target = targetAt(schematic, hit.getBlockPos().offset(hit.getSide()), slots);
            if (target == null) return null;
            if (matches(target, hit, stack(target.slot()))) return new Placement(target, mc.player.getYaw(), mc.player.getPitch(), null);
            if (diagnostics != null) diagnostics.geometryRejected++;
            return null;
        }

        Vec3d eye = mc.player.getEyePos();
        BlockPos first = BlockPos.ofFloored(eye.add(-reach, -reach, -reach));
        BlockPos last = BlockPos.ofFloored(eye.add(reach, reach, reach));
        List<Target> targets = new ArrayList<>();
        wantedItems.clear();
        for (BlockPos pos : BlockPos.iterate(first, last)) {
            if (new Box(pos).squaredMagnitude(eye) > reach * reach) continue;
            Target target = targetAt(schematic, pos, slots);
            if (target == null) {
                Target toggle = toggleAt(schematic, pos);
                if (toggle != null) targets.add(toggle);
                continue;
            }
            targets.add(target);
            wantedItems.add(target.state().getBlock().asItem());
        }
        // Blocks already on the hotbar go first, so the inventory is touched only when they have nothing left to place.
        targets.sort(Comparator.<Target>comparingInt(target -> target.slot() >= 9 ? 1 : 0)
            .thenComparingDouble(target -> eye.squaredDistanceTo(Vec3d.ofCenter(target.pos()))));
        for (Target target : targets) {
            Placement placement = target.toggle() ? aimAtToggle(target, eye, reach) : aimAtSupport(target, eye, reach);
            if (placement != null) return placement;
        }
        // Only when nothing in reach can be placed against a neighbour, so normal builds keep growing from supports.
        if (airPlace.get()) {
            for (Target target : targets) {
                if (target.toggle()) continue;
                Placement placement = aimInAir(target, eye, reach);
                if (placement != null) return placement;
            }
        }
        return null;
    }

    private Map<Item, Integer> hotbarSlots() {
        Map<Item, Integer> slots = new HashMap<>();
        int selected = mc.player.getInventory().selectedSlot;
        ItemStack held = stack(selected);
        if (!held.isEmpty() && held.getItem() instanceof BlockItem) slots.put(held.getItem(), selected);
        if (autoSwitch.get()) {
            for (int slot = 0; slot < 9; slot++) {
                ItemStack stack = stack(slot);
                if (!stack.isEmpty() && stack.getItem() instanceof BlockItem) slots.putIfAbsent(stack.getItem(), slot);
            }
            if (fromInventory.get()) {
                // The biggest stack of each block: a small one would at once be topped up by Meteor's Auto Replenish,
                // whose clicks then cross ours.
                Map<Item, Integer> fromMain = new HashMap<>();
                for (int slot = 9; slot < 36; slot++) {
                    ItemStack stack = stack(slot);
                    if (stack.isEmpty() || !(stack.getItem() instanceof BlockItem)) continue;
                    Integer known = fromMain.get(stack.getItem());
                    if (known == null || stack.getCount() > stack(known).getCount()) fromMain.put(stack.getItem(), slot);
                }
                fromMain.forEach(slots::putIfAbsent);
            }
        }
        return slots;
    }

    private Target targetAt(Schematic schematic, BlockPos pos, Map<Item, Integer> slots) {
        if (!schematic.inLayer().test(pos) || retryAt.containsKey(pos) || isPending(pos)) return null;
        BlockState wanted = schematic.blocks().getBlockState(pos);
        if (!fillable(pos, wanted)) return null;
        // Falling blocks (sand, gravel, concrete powder, anvils) are never placed or fetched: they fall where nothing holds them.
        if (wanted.isAir() || wanted.getBlock() instanceof FallingBlock || wanted.getBlock() instanceof DoorBlock
            || wanted.getBlock() instanceof BedBlock || wanted.getBlock() instanceof TallPlantBlock) return null;
        Integer slot = slots.get(wanted.getBlock().asItem());
        if (slot == null) {
            if (diagnostics != null) diagnostics.missingMaterial++;
            return null;
        }
        if (diagnostics != null) diagnostics.candidates++;
        return new Target(pos.toImmutable(), wanted, slot);
    }

    /** A trapdoor or fence gate standing as the schematic wants, only open where it should be closed or the other way round. */
    private Target toggleAt(Schematic schematic, BlockPos pos) {
        if (mc.player.isSneaking() || !schematic.inLayer().test(pos) || retryAt.containsKey(pos) || isPending(pos)) return null;
        BlockState current = world.getBlockState(pos);
        if (!canToggleByHand(current)) return null;
        BlockState wanted = schematic.blocks().getBlockState(pos);
        if (!current.isOf(wanted.getBlock()) || current.get(Properties.OPEN) == wanted.get(Properties.OPEN)
            || !samePlacement(current, wanted)) return null;
        if (diagnostics != null) diagnostics.candidates++;
        return new Target(pos.toImmutable(), wanted, -1, true);
    }

    private static boolean canToggleByHand(BlockState state) {
        Block block = state.getBlock();
        return state.contains(Properties.OPEN)
            && (block instanceof TrapdoorBlock && !state.isOf(Blocks.IRON_TRAPDOOR) || block instanceof FenceGateBlock);
    }

    /** Whether the placed state agrees with the schematic in everything the placement itself decides. */
    private static boolean samePlacement(BlockState placed, BlockState wanted) {
        if (placed.getBlock() != wanted.getBlock()) return false;
        Block block = wanted.getBlock();
        boolean connecting = block instanceof HorizontalConnectingBlock || block instanceof WallBlock
            || block instanceof ConnectingBlock || block instanceof TripwireBlock;
        for (Property<?> property : wanted.getProperties()) {
            if (NOT_PLACED.contains(property) || connecting && CONNECTIONS.contains(property)) continue;
            if (!placed.get(property).equals(wanted.get(property))) return false;
        }
        return true;
    }

    /** The server's state answers the attempt: the right placement, or for a toggle also the right open state. */
    private static boolean answered(Target target, BlockState state) {
        // For a double slab either half answers the first click, and one more candle any click: the next search sends the rest.
        if (isDoubleSlab(target.state())) return state.isOf(target.state().getBlock());
        if (countOf(target.state()) != null) return stepTowards(state, target.state());
        if (!samePlacement(state, target.state())) return false;
        return !target.toggle() || state.get(Properties.OPEN) == target.state().get(Properties.OPEN);
    }

    private Placement aimAtToggle(Target target, Vec3d eye, double reach) {
        BlockPos pos = target.pos();
        BlockState state = world.getBlockState(pos);
        for (Direction side : Direction.values()) {
            Vec3d normal = Vec3d.of(side.getVector());
            for (Box box : state.getOutlineShape(world, pos, ShapeContext.of(mc.player)).getBoundingBoxes()) {
                for (double u : FACE_SAMPLES) {
                    for (double v : FACE_SAMPLES) {
                        Vec3d point = facePoint(box, side, u, v).add(Vec3d.of(pos));
                        if (eye.subtract(point).dotProduct(normal) <= 0 || eye.squaredDistanceTo(point) > reach * reach) continue;
                        if (diagnostics != null) diagnostics.raycasts++;
                        BlockHitResult hit = traceFromEye(eye, point.subtract(normal.multiply(FACE_EPSILON)));
                        if (hit.getType() != HitResult.Type.BLOCK || !hit.getBlockPos().equals(pos)) continue;
                        Vec3d offset = hit.getPos().subtract(eye);
                        float yaw = (float) Rotations.getYaw(hit.getPos());
                        float pitch = (float) -Math.toDegrees(Math.atan2(offset.y, offset.horizontalLength()));
                        return new Placement(target, yaw, pitch, null);
                    }
                }
            }
        }
        return null;
    }

    private boolean canFill(BlockPos pos) {
        return world.isInBuildLimit(pos) && world.getWorldBorder().contains(pos)
            && world.isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4) && world.getBlockState(pos).isAir();
    }

    private Placement aimAtSupport(Target target, Vec3d eye, double reach) {
        ItemStack stack = stack(target.slot());
        for (Direction side : Direction.values()) {
            Placement placement = aimAtFace(target, target.pos().offset(side.getOpposite()), side, stack, eye, reach);
            if (placement != null) return placement;
        }
        // The second half of a double slab also goes in by clicking the slab already there.
        if (growsInPlace(target.pos(), target.state())) {
            for (Direction side : Direction.values()) {
                Placement placement = aimAtFace(target, target.pos(), side, stack, eye, reach);
                if (placement != null) return placement;
            }
        }
        return null;
    }

    private Placement aimAtFace(Target target, BlockPos support, Direction side, ItemStack stack, Vec3d eye, double reach) {
        BlockState base = world.getBlockState(support);
        if (base.isAir() || !canUseSupport(base.getBlock())) return null;

        Vec3d normal = Vec3d.of(side.getVector());
        for (Box box : base.getOutlineShape(world, support, ShapeContext.of(mc.player)).getBoundingBoxes()) {
            for (double u : FACE_SAMPLES) {
                for (double v : FACE_SAMPLES) {
                    Vec3d point = facePoint(box, side, u, v).add(Vec3d.of(support));
                    if (eye.subtract(point).dotProduct(normal) <= 0 || eye.squaredDistanceTo(point) > reach * reach) continue;

                    if (diagnostics != null) diagnostics.raycasts++;
                    BlockHitResult hit = traceFromEye(eye, point.subtract(normal.multiply(FACE_EPSILON)));
                    if (hit.getType() != HitResult.Type.BLOCK || !hit.getBlockPos().equals(support) || hit.getSide() != side) continue;

                    float yaw = (float) Rotations.getYaw(hit.getPos());
                    Vec3d offset = hit.getPos().subtract(eye);
                    float pitch = (float) -Math.toDegrees(Math.atan2(offset.y, offset.horizontalLength()));
                    if (matchesAtAngle(target, hit, stack, yaw, pitch)) return new Placement(target, yaw, pitch, null);
                    if (diagnostics != null) diagnostics.geometryRejected++;
                }
            }
        }
        return null;
    }

    private static boolean isDoubleSlab(BlockState state) {
        return state.contains(Properties.SLAB_TYPE) && state.get(Properties.SLAB_TYPE) == SlabType.DOUBLE;
    }

    /** Blocks that take more of the same item into one spot: candles, sea pickles, turtle eggs, snow layers. */
    private static IntProperty countOf(BlockState state) {
        for (IntProperty property : COUNTS) if (state.contains(property)) return property;
        return null;
    }

    /**
     * Whether a block placed now (or standing there) is a step towards the schematic's: a single slab of a double one,
     * or fewer candles, pickles, eggs or layers than wanted, standing as wanted otherwise.
     */
    private static boolean stepTowards(BlockState state, BlockState wanted) {
        if (!state.isOf(wanted.getBlock())) return false;
        if (isDoubleSlab(wanted)) return true;
        IntProperty count = countOf(wanted);
        return count != null && state.get(count) <= wanted.get(count) && samePlacement(state.with(count, wanted.get(count)), wanted);
    }

    /** Part of the schematic's block stands there already: the rest goes into the same spot with another click. */
    private boolean growsInPlace(BlockPos pos, BlockState wanted) {
        BlockState current = world.getBlockState(pos);
        if (isDoubleSlab(wanted)) return current.isOf(wanted.getBlock()) && !isDoubleSlab(current);
        IntProperty count = countOf(wanted);
        return count != null && stepTowards(current, wanted) && current.get(count) < wanted.get(count);
    }

    private boolean fillable(BlockPos pos, BlockState wanted) {
        return canFill(pos) || growsInPlace(pos, wanted) && world.isInBuildLimit(pos) && world.getWorldBorder().contains(pos);
    }

    /**
     * Clicks the empty target spot itself: air is replaceable, so the server places the block right there.
     * Faces turned to the player are tried first; the others only when the block's state needs that side.
     */
    private Placement aimInAir(Target target, Vec3d eye, double reach) {
        ItemStack stack = stack(target.slot());
        Box box = new Box(target.pos());
        Vec3d center = Vec3d.ofCenter(target.pos());
        for (int pass = 0; pass < 2; pass++) {
            for (Direction side : Direction.values()) {
                Vec3d normal = Vec3d.of(side.getVector());
                boolean facing = eye.subtract(center.add(normal.multiply(0.5))).dotProduct(normal) > 0;
                if (facing != (pass == 0)) continue;
                for (double u : FACE_SAMPLES) {
                    for (double v : FACE_SAMPLES) {
                        Vec3d point = facePoint(box, side, u, v);
                        if (eye.squaredDistanceTo(point) > reach * reach) continue;

                        // Nothing may stand between the eye and the clicked point.
                        if (diagnostics != null) diagnostics.raycasts++;
                        if (traceFromEye(eye, point).getType() != HitResult.Type.MISS) continue;

                        BlockHitResult hit = new BlockHitResult(point, side, target.pos(), false);
                        float yaw = (float) Rotations.getYaw(point);
                        Vec3d offset = point.subtract(eye);
                        float pitch = (float) -Math.toDegrees(Math.atan2(offset.y, offset.horizontalLength()));
                        if (matchesAtAngle(target, hit, stack, yaw, pitch)) return new Placement(target, yaw, pitch, hit);
                        if (diagnostics != null) diagnostics.geometryRejected++;
                    }
                }
            }
        }
        return null;
    }

    private static Vec3d facePoint(Box box, Direction side, double u, double v) {
        boolean positive = side.getDirection() == Direction.AxisDirection.POSITIVE;
        return switch (side.getAxis()) {
            case X -> new Vec3d(positive ? box.maxX : box.minX, MathHelper.lerp(u, box.minY, box.maxY), MathHelper.lerp(v, box.minZ, box.maxZ));
            case Y -> new Vec3d(MathHelper.lerp(u, box.minX, box.maxX), positive ? box.maxY : box.minY, MathHelper.lerp(v, box.minZ, box.maxZ));
            case Z -> new Vec3d(MathHelper.lerp(u, box.minX, box.maxX), MathHelper.lerp(v, box.minY, box.maxY), positive ? box.maxZ : box.minZ);
        };
    }

    private boolean matchesAtAngle(Target target, BlockHitResult hit, ItemStack stack, float yaw, float pitch) {
        float oldYaw = mc.player.getYaw(), oldPitch = mc.player.getPitch();
        try {
            // Some vanilla blocks read the player's facing directly during placement prediction.
            mc.player.setYaw(yaw);
            mc.player.setPitch(pitch);
            if (!matchesAround(target, hit, stack)) return false;
            // Near the border of two facings the server could pick the other one: the facing must hold a little around the aim.
            for (int corner = 0; corner < 4; corner++) {
                mc.player.setYaw(yaw + ((corner & 1) == 0 ? -ANGLE_MARGIN : ANGLE_MARGIN));
                mc.player.setPitch(MathHelper.clamp(pitch + (corner < 2 ? -ANGLE_MARGIN : ANGLE_MARGIN), -90, 90));
                if (!matches(target, hit, stack)) return false;
            }
            return true;
        } finally {
            mc.player.setYaw(oldYaw);
            mc.player.setPitch(oldPitch);
        }
    }

    private boolean matches(Target target, BlockHitResult hit, ItemStack stack) {
        if (stack.isEmpty() || !(stack.getItem() instanceof BlockItem item)
            || stack.getItem() != target.state().getBlock().asItem() || hit.isInsideBlock()) return false;
        boolean inPlace = hit.getBlockPos().equals(target.pos());
        BlockState current = world.getBlockState(target.pos());
        if (inPlace ? !(current.isAir() || growsInPlace(target.pos(), target.state()))
            : !hit.getBlockPos().offset(hit.getSide()).equals(target.pos())) return false;
        if (!canUseSupport(world.getBlockState(hit.getBlockPos()).getBlock())) return false;

        ItemPlacementContext context = new ItemPlacementContext(mc.player, Hand.MAIN_HAND, stack, hit);
        if (!context.canPlace()) return false;
        context = item.getPlacementContext(context);
        if (context == null || !context.getBlockPos().equals(target.pos())) return false;
        BlockState placed = ((BlockItemInvoker) item).onfocus$getPlacementState(context);
        if (placed == null) return false;
        placed = stack.getOrDefault(DataComponentTypes.BLOCK_STATE, BlockStateComponent.DEFAULT).applyToState(placed);
        // The first half of a double slab may be either half, and a candle may go in one at a time: later clicks add the rest.
        if (isDoubleSlab(target.state()) && current.isAir() && placed.isOf(target.state().getBlock())) return true;
        if (countOf(target.state()) != null) return stepTowards(placed, target.state());
        return samePlacement(placed, target.state());
    }

    /**
     * matches, and still so with the click moved a little along the face. Halves of slabs, stairs and trapdoors
     * flip at the middle of a side: a click right there could land on the other half once the server rounds it.
     */
    private boolean matchesAround(Target target, BlockHitResult hit, ItemStack stack) {
        if (!matches(target, hit, stack)) return false;
        Direction.Axis across = hit.getSide().getAxis();
        for (Direction.Axis axis : Direction.Axis.values()) {
            if (axis == across) continue;
            for (int sign = -1; sign <= 1; sign += 2) {
                double shift = sign * HIT_MARGIN;
                Vec3d moved = hit.getPos().add(axis == Direction.Axis.X ? shift : 0, axis == Direction.Axis.Y ? shift : 0,
                    axis == Direction.Axis.Z ? shift : 0);
                if (!matches(target, new BlockHitResult(moved, hit.getSide(), hit.getBlockPos(), hit.isInsideBlock()), stack)) return false;
            }
        }
        return true;
    }

    private boolean canUseSupport(Block block) {
        return mc.player.isSneaking() || !(BlockUtils.isClickable(block) || block instanceof LeverBlock
            || block instanceof AbstractRedstoneGateBlock || block instanceof CakeBlock || block instanceof CandleCakeBlock
            || block instanceof ComposterBlock || block instanceof DragonEggBlock || block instanceof RespawnAnchorBlock);
    }

    private boolean isCurrentTarget(Target target, Schematic schematic) {
        if (target.toggle()) {
            Target still = toggleAt(schematic, target.pos());
            return still != null && still.state().equals(target.state());
        }
        return mc.player.getInventory().selectedSlot == target.slot() && fillable(target.pos(), target.state())
            && schematic.inLayer().test(target.pos()) && schematic.blocks().getBlockState(target.pos()).equals(target.state());
    }

    private BlockHitResult traceFromEye(Vec3d eye, Vec3d end) {
        return world.raycast(new RaycastContext(eye, end, RaycastContext.ShapeType.OUTLINE,
            RaycastContext.FluidHandling.NONE, mc.player));
    }

    private void tryPlace(Target target, Schematic schematic, double reach, BlockHitResult airHit) {
        if (!isCurrentTarget(target, schematic)) {
            if (diagnostics != null) diagnostics.staleTargets++;
            return;
        }
        Vec3d eye = mc.player.getEyePos();
        BlockHitResult hit;
        if (airHit != null) {
            // A look ray finds nothing at an empty spot, so send the click that was planned, if it is still free and in reach.
            hit = eye.squaredDistanceTo(airHit.getPos()) <= reach * reach
                && traceFromEye(eye, airHit.getPos()).getType() == HitResult.Type.MISS ? airHit : null;
        } else {
            hit = autoAim.get()
                ? traceFromEye(eye, eye.add(mc.player.getRotationVec(1).multiply(reach)))
                : (BlockHitResult) mc.player.raycast(reach, 1, false);
        }
        boolean aimed = hit != null && hit.getType() == HitResult.Type.BLOCK && (target.toggle()
            ? hit.getBlockPos().equals(target.pos())
            : matchesAround(target, hit, mc.player.getMainHandStack()));
        if (!aimed) {
            if (diagnostics != null) diagnostics.missedAim++;
            return;
        }
        if (diagnostics != null && airHit != null) diagnostics.airSent++;
        if (diagnostics != null && target.toggle()) diagnostics.toggles++;

        pending.add(new Attempt(target, world.getBlockState(target.pos()), tick + confirmationTimeout.get()));
        nextPlace = tick + placeDelay.get();
        ActionResult result = mc.interactionManager.interactBlock(mc.player, Hand.MAIN_HAND, hit);
        if (diagnostics != null) {
            diagnostics.sent++;
            if (!result.isAccepted()) diagnostics.localDeclines++;
        }
        if (result instanceof ActionResult.Success success && success.swingSource() == ActionResult.SwingSource.CLIENT) {
            mc.player.swingHand(Hand.MAIN_HAND);
        }
    }

    private ItemStack stack(int slot) {
        return mc.player.getInventory().getStack(slot);
    }

    @EventHandler
    private void onPacket(PacketEvent.Receive event) {
        if (pending.isEmpty() && settling.isEmpty()) return;
        if (event.packet instanceof BlockUpdateS2CPacket update) confirm(update.getPos(), update.getState());
        else if (event.packet instanceof ChunkDeltaUpdateS2CPacket updates) updates.visitUpdates(this::confirm);
    }

    private void confirm(BlockPos pos, BlockState state) {
        // visitUpdates reuses one mutable position, so compare it here and keep only the attempt.
        for (Attempt attempt : pending) {
            if (attempt.target.pos().equals(pos)) answer(attempt, state);
        }
        Settling recent = settling.get(pos);
        if (recent != null && !answered(recent.target(), state)) {
            // Most likely the server's end-of-tick copy of the old block: keep the spot alone until the real one is in.
            BlockPos spot = pos.toImmutable();
            String seen = "pos=" + spot.toShortString() + " wanted=" + recent.target().state() + " update=" + state;
            mc.execute(() -> {
                retryAt.merge(spot, tick + SETTLE_TICKS, Math::max);
                if (diagnostics != null) diagnostics.lateUpdate(seen);
            });
        }
    }

    private void answer(Attempt attempt, BlockState state) {
        long receivedAt = System.nanoTime();
        boolean placed = answered(attempt.target, state);
        // An old copy of the block before the click, sent before the server saw it: wait for the real answer.
        // For a click into air the old state is air, which is also how the server refuses: that stays a refusal.
        if (!placed && !attempt.before.isAir() && state.equals(attempt.before)) return;
        if (!placed) attempt.otherReply = state;
        mc.execute(() -> {
            if (!pending.remove(attempt)) return;
            if (diagnostics != null) diagnostics.response.record(receivedAt - attempt.sentAt);
            if (placed) {
                consecutiveTimeouts = 0;
                confirmed++;
                BlockPos spot = attempt.target.pos();
                settling.put(spot, new Settling(attempt.target, tick + SETTLE_TICKS));
                retryAt.merge(spot, tick + SETTLE_TICKS, Math::max);
                return;
            }
            // The server answered with another state: it refused the placement (anti-cheat, protection or a
            // support it doesn't have). Stop pipelining for a while so a strict server sees one placement at a time.
            retryAt.put(attempt.target.pos(), tick + retryDelay.get());
            if (inFlight.get() > 1 && tick >= backoffUntil) LOG.info("Rejected " + attempt.target.state() + " at "
                + attempt.target.pos().toShortString() + " (server has " + state + "), placing one at a time for "
                + REJECT_BACKOFF_TICKS + " ticks");
            backoffUntil = tick + REJECT_BACKOFF_TICKS;
            if (diagnostics != null) diagnostics.reject(attempt, state);
        });
    }

    private void tickDiagnostics() {
        if (!diagnosticLogging.get()) {
            if (diagnostics != null) finishDiagnostics("logging disabled", System.nanoTime());
            return;
        }
        long now = System.nanoTime();
        Tuning tuning = new Tuning(reach(), range.get(), placeDelay.get(), confirmationTimeout.get(), retryDelay.get(),
            inFlight.get(), autoAim.get(), autoSwitch.get(), autoSwitch.get() && fromInventory.get(), airPlace.get());
        if (diagnostics != null && mc.currentScreen == null && !diagnostics.tuning.equals(tuning)) {
            finishDiagnostics("settings changed", now);
        }
        if (diagnostics != null && now - diagnostics.startedAt >= LOG_INTERVAL_NANOS) finishDiagnostics("interval", now);
        if (diagnostics == null) {
            diagnostics = new Diagnostics(now, tuning);
            if (tick == 1) LOG.info("Started | " + tuning);
        }
        diagnostics.ticks++;
    }

    private void finishDiagnostics(String reason, long now) {
        if (diagnostics == null) return;
        LOG.info(diagnostics.summary(reason, now, confirmed));
        diagnostics = null;
    }

    private static final class Diagnostics {
        final long startedAt;
        final Tuning tuning;
        final Timings search = new Timings();
        final Timings rotation = new Timings();
        final Timings response = new Timings();
        int ticks, pausedTicks, serverWaitTicks, rotationWaitTicks, placeDelayTicks;
        int noSchematic, emptySearches, emptyHotbar, missingMaterial, candidates, raycasts, geometryRejected;
        int inventoryFetches, fetchWaits, noFreeHotbar, toggles, lateUpdates;
        String lastLate = "-";
        int sent, airSent, slotSwaps, localDeclines, staleTargets, missedAim, timeouts, otherStateOnTimeout, rejected;
        String lastReject = "-";
        String lastTimeout = "-";

        Diagnostics(long startedAt, Tuning tuning) {
            this.startedAt = startedAt;
            this.tuning = tuning;
        }

        void timeout(Attempt attempt) {
            timeouts++;
            BlockState reply = attempt.otherReply;
            if (reply != null) otherStateOnTimeout++;
            lastTimeout = "wanted=" + attempt.target.state() + " received=" + (reply == null ? "no block update" : reply);
        }

        void lateUpdate(String seen) {
            lateUpdates++;
            lastLate = seen;
        }

        void reject(Attempt attempt, BlockState reply) {
            rejected++;
            lastReject = "wanted=" + attempt.target.state() + " received=" + reply;
        }

        String summary(String reason, long now, int confirmedTotal) {
            double seconds = (now - startedAt) / 1e9;
            return String.format(Locale.ROOT,
                "%s %.1fs | %s | ticks=%d paused=%d waitingForServer=%d waitingForRotation=%d placeDelayTicks=%d | "
                    + "searches=%d empty=%d noSchematic=%d emptyHotbar=%d missingMaterial=%d candidates=%d raycasts=%d stateOrContextRejected=%d searchAvgMaxMs=%s | "
                    + "sent=%d airSent=%d slotSwaps=%d inventoryFetches=%d fetchWaits=%d noFreeHotbar=%d toggles=%d confirmed=%d rate=%.2f/s confirmedTotal=%d localDeclines=%d staleTargets=%d missedAim=%d "
                    + "timeouts=%d timeoutsWithDifferentState=%d rejected=%d rotationAvgMaxMs=%s responseAvgMaxMs=%s lastTimeout=[%s] lastReject=[%s] lateUpdates=%d lastLate=[%s]",
                reason, seconds, tuning, ticks, pausedTicks, serverWaitTicks, rotationWaitTicks, placeDelayTicks,
                search.count, emptySearches, noSchematic, emptyHotbar, missingMaterial, candidates, raycasts,
                geometryRejected, search.averageAndMax(), sent, airSent, slotSwaps, inventoryFetches, fetchWaits, noFreeHotbar, toggles, response.count, response.count / Math.max(0.001, seconds),
                confirmedTotal, localDeclines, staleTargets, missedAim, timeouts, otherStateOnTimeout,
                rejected, rotation.averageAndMax(), response.averageAndMax(), lastTimeout, lastReject, lateUpdates, lastLate);
        }
    }

    private static final class Timings {
        int count;
        long total, max;

        void record(long nanos) {
            count++;
            total += nanos;
            max = Math.max(max, nanos);
        }

        String averageAndMax() {
            return count == 0 ? "-" : String.format(Locale.ROOT, "%.2f/%.2f", total / (count * 1e6), max / 1e6);
        }
    }

    /** Kept separate so the module can be loaded on profiles without Litematica. */
    private static final class LitematicaAccess {
        static Schematic current() {
            var schematic = SchematicWorldHandler.getSchematicWorld();
            return schematic == null ? null : new Schematic(schematic, DataManager.getRenderLayerRange()::isPositionWithinRange);
        }
    }
}
