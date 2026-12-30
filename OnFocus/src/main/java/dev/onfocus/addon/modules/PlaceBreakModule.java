package dev.onfocus.addon.modules;

import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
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
import net.minecraft.block.BlockState;
import net.minecraft.block.ShapeContext;
import net.minecraft.block.ShulkerBoxBlock;
import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.client.gui.screen.ingame.InventoryScreen;
import net.minecraft.client.network.ClientPlayNetworkHandler;
import net.minecraft.client.option.KeyBinding;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.BlockItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.network.DisconnectionInfo;
import net.minecraft.network.packet.c2s.play.PlayerActionC2SPacket;
import net.minecraft.network.packet.c2s.play.PlayerInteractBlockC2SPacket;
import net.minecraft.network.packet.c2s.play.PlayerInteractItemC2SPacket;
import net.minecraft.network.packet.s2c.play.BlockUpdateS2CPacket;
import net.minecraft.network.packet.s2c.play.ChunkDeltaUpdateS2CPacket;
import net.minecraft.network.packet.s2c.play.PlayerActionResponseS2CPacket;
import net.minecraft.network.packet.s2c.play.PlayerPositionLookS2CPacket;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.ActionResult;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

import java.util.ArrayDeque;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Predicate;

/**
 * A block that turns into another once placed, by itself or with an item used on it, mined over and
 * over: places one next to the player, waits for the server to show the changed block, breaks it with a tool and starts over. One
 * block is handled at a time and, by default, every step waits for the server's answer, so the pace
 * follows the ping. Each refusal makes it slow down by itself.
 * <p>
 * Subclasses say what is placed ("raw" until it changes, "done" after), with what it is broken and
 * where it may go. The rest - spots, aiming, timing, items, collecting the drops - is shared here.
 * <p>
 * Since 1.21 Efficiency is an attribute that the server applies a tick after the tool is in hand, so
 * the tool is taken right after placing, not right before breaking.
 */
public abstract class PlaceBreakModule extends Module {
    private static final double[] FACE_SAMPLES = {0.5, 0.25, 0.75};
    private static final Direction[] SUPPORT_SIDES = {Direction.UP, Direction.NORTH, Direction.SOUTH, Direction.WEST, Direction.EAST, Direction.DOWN};
    private static final int SEARCH_INTERVAL = 10;
    private static final int SETBACK_PAUSE = 20;
    private static final int MAX_BACKOFF = 100;
    private static final int FAILURES_PER_SPOT = 3;
    protected static final int BAD_SPOT_TICKS = 200;
    private static final int MAX_MINING_TICKS = 100;
    private static final int MAX_SLOWDOWN = 20;
    private static final int SPEED_UP_AFTER = 20;
    private static final int RECENT_LINES = 40;
    /** Drops this close to the player are on their way into the inventory. */
    private static final double PENDING_RADIUS = 3;
    /** The last drops are picked up on the spot first: a fresh one merges into the pile and delays the whole pile. */
    private static final int COLLECT_WAIT = 40;
    private static final int COLLECT_LIMIT = 600;
    private static final int COLLECT_ITEM_LIMIT = 100;
    private static final int COLLECT_RADIUS = 8;

    /** The words used in settings, messages and the log. */
    protected record Names(String logName, String logTag, String block, String placeItems, String tool, String product, String verb) {}

    protected record Spot(BlockPos pos, BlockPos support, Direction side) {}
    protected record Aim(Vec3d eye, float yaw, float pitch) {}

    /** USE is an item used on its own before placing, CHANGE an item used on the placed block. */
    private enum Step { USE, PLACE, CHANGE, BREAK }

    protected final Names names;
    protected final ModuleLog log;

    protected final SettingGroup general = settings.getDefaultGroup();
    protected final SettingGroup timing = settings.createGroup("Timing");
    protected final SettingGroup logging = settings.createGroup("Logging");

    protected final Setting<Double> range;
    protected final Setting<Integer> minDurability;
    protected final Setting<Boolean> collectLeftovers;
    protected final Setting<Integer> placeDelay;
    protected final Setting<Integer> breakDelay;
    protected final Setting<Integer> switchDelay;
    protected final Setting<Integer> inventoryDelay;
    protected final Setting<Boolean> waitForServer;
    protected final Setting<Integer> timeout;
    protected final Setting<Boolean> autoSlowdown;
    protected final Setting<Boolean> logCycles;
    protected final Setting<Integer> summaryInterval;

    protected ClientWorld world;
    protected Spot spot;
    private Aim aim;
    protected final Map<BlockPos, Long> badSpots = new HashMap<>();
    protected long tick;
    protected long nextAction;
    protected long nextSearch;
    protected long switchedAt;
    private int lastPlaceSlot = -1;
    private Item lastPlaced;
    protected String idleReason;

    /** The step sent to the server and not answered yet. */
    private Step waiting;
    private long sentTick;
    private long sentAt;
    private long cycleStartedAt;
    private boolean mining;
    private boolean miningDone;
    private int miningTicks;
    private float miningDelta;
    private double placeMs;
    private String using;

    private boolean acting;
    private int sentSequence;

    // Written on the network thread
    private volatile BlockPos watched;
    private volatile int ackedSequence;
    private volatile boolean sawPlaced;
    private volatile boolean sawRaw;
    private volatile boolean sawDone;
    private volatile boolean sawGone;
    private volatile long answeredAt;
    private volatile boolean setback;
    private final AtomicInteger packets = new AtomicInteger();

    /** Why the work is over, while the last drops are being picked up. */
    private String finished;
    private long collectSince;
    private Vec3d collectCenter;
    private ItemEntity collectTarget;
    private long collectTargetSince;
    private boolean walking;
    private final Set<Integer> unreachable = new HashSet<>();

    protected int made;
    private int productAtStart;
    private int failuresInRow;
    private int goodInRow;
    private int slowdown;
    private final ArrayDeque<String> recent = new ArrayDeque<>();
    private long startedAt;
    private String tuning;
    private Stats stats;

    protected PlaceBreakModule(String name, String description, Names names) {
        super(OnFocusAddon.CATEGORY, name, description);
        this.names = names;
        this.log = new ModuleLog(names.logName(), names.logTag());

        range = general.add(new DoubleSetting.Builder()
            .name("range").description("How far from your eyes the " + names.block() + " may be placed. The spot closest to your feet is used, so the drops are picked up.")
            .defaultValue(4).range(1, 6).sliderRange(1, 6).build());
        minDurability = general.add(new IntSetting.Builder()
            .name("min-durability").description("Doesn't use a " + names.tool() + " with this much durability left or less.")
            .defaultValue(10).range(0, 500).sliderRange(0, 100).build());
        collectLeftovers = general.add(new BoolSetting.Builder()
            .name("collect-leftovers").description("After the last one walks straight to the " + names.product() + " still lying within 8 blocks. Never breaks blocks: stops at walls, drops of more than 2 blocks and lava.")
            .defaultValue(true).build());

        placeDelay = timing.add(new IntSetting.Builder()
            .name("place-delay").description("Minimum ticks from breaking a block to placing the next one.")
            .defaultValue(1).range(0, 40).sliderRange(0, 20).build());
        breakDelay = timing.add(new IntSetting.Builder()
            .name("break-delay").description("Minimum ticks from placing a block to breaking it. Below 2 the " + names.tool() + "'s Efficiency may not work yet.")
            .defaultValue(2).range(1, 40).sliderRange(1, 20).build());
        switchDelay = timing.add(new IntSetting.Builder()
            .name("switch-delay").description("Minimum ticks from taking the " + names.placeItems() + " in hand to placing one.")
            .defaultValue(1).range(0, 20).sliderRange(0, 10).build());
        inventoryDelay = timing.add(new IntSetting.Builder()
            .name("inventory-delay").description("Ticks to wait after moving a stack from the inventory to the hotbar.")
            .defaultValue(6).range(1, 60).sliderRange(1, 20).build());
        waitForServer = timing.add(new BoolSetting.Builder()
            .name("wait-for-server").description("Breaks the block only once the server has confirmed it. Off is faster on a high ping, but riskier. Breaking is always confirmed.")
            .defaultValue(true).build());
        timeout = timing.add(new IntSetting.Builder()
            .name("timeout").description("Ticks to wait for the server's answer before counting the step as failed.")
            .defaultValue(40).range(10, 200).sliderRange(10, 100).build());
        autoSlowdown = timing.add(new BoolSetting.Builder()
            .name("auto-slowdown").description("Adds 2 ticks to the delays after every failure and takes them back one by one while all goes well.")
            .defaultValue(true).build());

        logCycles = logging.add(new BoolSetting.Builder()
            .name("log-cycles").description("Logs every block with its timings to onfocus/logs/" + names.logName() + ".log.")
            .defaultValue(true).build());
        summaryInterval = logging.add(new IntSetting.Builder()
            .name("summary-interval").description("Seconds between the summaries in the log: speed, response times, packets per second, failures.")
            .defaultValue(10).range(5, 300).sliderRange(5, 60).build());
    }

    // What the subclass decides

    /** An item to place, of the kinds and colours the settings allow. */
    protected abstract boolean isPlaceItem(ItemStack stack);

    /** What a placed item drops once changed and broken. */
    protected abstract Item productOf(Item placeItem);

    protected abstract boolean isProduct(ItemStack stack);

    protected abstract boolean isTool(ItemStack stack);

    /** The block tools are compared on. */
    protected abstract BlockState toolTarget();

    /** The block checked for room at a spot. */
    protected abstract BlockState placeState();

    /** The placed block, changed. */
    protected abstract boolean isDone(BlockState state);

    /** The placed block, not changed (yet). */
    protected abstract boolean isRaw(BlockState state);

    /** Why it stayed raw, for the log. */
    protected abstract String rawReason();

    /** A raw block never changes later: the spot is left at once instead of waiting for the timeout. */
    protected boolean rawIsFinal() {
        return false;
    }

    /** What a spot may hold to place there. */
    protected boolean isEmpty(BlockState state) {
        return state.isAir();
    }

    /** Whether the block placed at this free spot will change. */
    protected boolean spotAllowed(BlockPos pos, BlockState state) {
        return true;
    }

    /** Added to a spot's score: lower is better. */
    protected double spotPenalty(BlockPos pos, BlockState state) {
        return 0;
    }

    /** Without a tool the block is broken with whatever is in hand. */
    protected boolean toolRequired() {
        return true;
    }

    /** The raw block changes only when an item is used on it, see {@link #takeChanger}. */
    protected boolean changesByHand() {
        return false;
    }

    /** Takes the item that changes the raw block. @return whether it is in hand */
    protected boolean takeChanger() {
        return false;
    }

    /** Minimum ticks from placing the raw block to changing it. */
    protected int changeDelay() {
        return 0;
    }

    /** Anything needed before the next block is placed or changed. @return whether it took this tick */
    protected boolean prepare() {
        return false;
    }

    /** Whether the server let {@link #useItem} do its work. */
    protected boolean useWorked() {
        return true;
    }

    /** Whether the item may leave the hotbar when nothing else there can. */
    protected boolean isSpareItem(ItemStack stack) {
        return false;
    }

    /** Why work can't go on here at all, or null. */
    protected String notReady() {
        return null;
    }

    /** No spot within reach. */
    protected abstract void noSpot();

    /** The subclass' own settings for the log. */
    protected String extraTuning() {
        return "";
    }

    protected final boolean isOurs(BlockState state) {
        return isDone(state) || isRaw(state);
    }

    // Lifecycle

    @Override
    public void onActivate() {
        startedAt = System.nanoTime();
        made = 0;
        productAtStart = mc.player == null ? 0 : count(this::isProduct);
        failuresInRow = goodInRow = slowdown = 0;
        recent.clear();
        tuning = tuning();
        log.info("Started | " + tuning + " | " + inventory());
        reset();
    }

    @Override
    public void onDeactivate() {
        if (stats != null) log.info(stats.summary("Last"));
        stats = null;
        log.info("Stopped after %.0fs | %s %d | %s".formatted((System.nanoTime() - startedAt) / 1e9, names.verb(), made, inventory()));
        logDisconnect();
        reset();
        watched = null;
    }

    @Override
    public String getInfoString() {
        return slowdown > 0 ? made + " (+" + slowdown + "t)" : Integer.toString(made);
    }

    protected void reset() {
        stopWalking();
        finished = null;
        collectTarget = null;
        unreachable.clear();
        world = mc.world;
        spot = null;
        aim = null;
        badSpots.clear();
        tick = nextAction = nextSearch = switchedAt = sentTick = 0;
        cycleStartedAt = 0;
        lastPlaceSlot = -1;
        lastPlaced = null;
        idleReason = null;
        waiting = null;
        mining = false;
        acting = false;
        setback = false;
        ackedSequence = -1;
        packets.set(0);
        stats = new Stats();
    }

    /** The connection still knows why it was closed when the module is stopped by leaving the server. */
    private void logDisconnect() {
        ClientPlayNetworkHandler handler = mc.getNetworkHandler();
        if (handler == null || handler.getConnection().isOpen()) return;
        DisconnectionInfo reason = handler.getConnection().method_60926();
        log.warn("DISCONNECTED: " + (reason == null ? "no reason given" : reason.reason().getString())
            + " | packets in the last second: " + packets.get() + " | " + tuning
            + "\nLast actions:\n  " + String.join("\n  ", recent));
    }

    // Server answers

    @EventHandler
    private void onSend(PacketEvent.Send event) {
        if (!acting || !mc.isOnThread()) return;
        if (event.packet instanceof PlayerInteractBlockC2SPacket packet) sentSequence = packet.getSequence();
        else if (event.packet instanceof PlayerInteractItemC2SPacket packet) sentSequence = packet.getSequence();
        else if (event.packet instanceof PlayerActionC2SPacket packet
            && packet.getAction() != PlayerActionC2SPacket.Action.ABORT_DESTROY_BLOCK) sentSequence = packet.getSequence();
    }

    @EventHandler
    private void onSent(PacketEvent.Sent event) {
        packets.incrementAndGet();
    }

    @EventHandler
    private void onReceive(PacketEvent.Receive event) {
        if (event.packet instanceof PlayerActionResponseS2CPacket ack) {
            answeredAt = System.nanoTime();
            ackedSequence = ack.sequence();
        } else if (event.packet instanceof BlockUpdateS2CPacket update) onBlock(update.getPos(), update.getState());
        else if (event.packet instanceof ChunkDeltaUpdateS2CPacket updates) updates.visitUpdates(this::onBlock);
        else if (event.packet instanceof PlayerPositionLookS2CPacket) setback = true;
    }

    private void onBlock(BlockPos pos, BlockState state) {
        if (!pos.equals(watched)) return;
        answeredAt = System.nanoTime();
        if (isDone(state)) sawPlaced = sawDone = true;
        else if (isRaw(state)) sawPlaced = sawRaw = true;
        else sawGone = true;
    }

    // Ticking

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.world == null || mc.player == null || mc.interactionManager == null) return;
        if (world != mc.world) {
            log.info("The world changed");
            reset();
        }
        tick++;
        stats.tick();

        if (tick % 20 == 0) {
            String now = tuning();
            if (mc.currentScreen == null && !now.equals(tuning)) {
                log.info(stats.summary("Before the change"));
                log.info("Settings changed | " + now);
                tuning = now;
                stats = new Stats();
            } else if (stats.seconds() >= summaryInterval.get()) {
                if (stats.busy()) log.info(stats.summary("Summary"));
                stats = new Stats();
            }
        }

        if (setback) {
            setback = false;
            stats.setbacks++;
            mining = false;
            nextAction = Math.max(nextAction, tick + SETBACK_PAUSE);
            log.warn("The server moved the player, pausing for " + SETBACK_PAUSE + " ticks");
            remember("setback");
        }
        settle();
    }

    /** Looks at the server's answer to the last step. */
    private void settle() {
        if (waiting == null || spot == null) return;

        BlockState state = world.getBlockState(spot.pos());
        boolean acked = ackedSequence >= sentSequence;
        boolean late = tick - sentTick >= timeout.get();

        if (waiting == Step.USE) {
            if (acked) {
                waiting = null;
                if (useWorked()) {
                    stats.use.record((answeredAt - sentAt) / 1e6);
                    remember(using + " confirmed");
                } else fail(using + " was refused", false);
            } else if (late) fail("no answer to " + using, false);
            return;
        }

        if (waiting == Step.CHANGE) {
            if (sawDone || acked && isDone(state)) {
                stats.change.record((answeredAt - sentAt) / 1e6);
                waiting = null;
                sawPlaced = true;
                remember("changing confirmed");
            } else if (late) {
                fail("no answer to changing", false);
            } else if (acked) {
                fail(isRaw(state) ? rawReason() : "the block is gone", false);
            }
            return;
        }

        if (waiting == Step.PLACE) {
            boolean placed = changesByHand() ? sawPlaced || acked && isOurs(state) : !sawRaw && sawPlaced || acked && isDone(state);
            if (placed) {
                placeMs = (answeredAt - sentAt) / 1e6;
                stats.place.record(placeMs);
                waiting = null;
                sawPlaced = true;
                remember("placing confirmed");
            } else if (rawIsFinal() && (sawRaw || acked && isRaw(state))) {
                // Placed, but it won't change here: break it anyway and look for another spot
                sawPlaced = true;
                log.warn("At " + spot.pos().toShortString() + " " + rawReason());
                badSpots.put(spot.pos(), tick + BAD_SPOT_TICKS);
                fail(rawReason(), false);
            } else if (late) {
                fail(acked && isRaw(state) ? rawReason() : "no answer to placing", false);
            } else if (acked && !isOurs(state)) {
                fail("placing was refused, the server has " + state.getBlock().getName().getString(), true);
            }
            return;
        }

        if (sawGone || acked && !isOurs(state)) {
            // Without wait-for-server a refused placement also leaves the spot empty
            if (!sawPlaced) {
                fail("placing was refused", true);
                return;
            }
            double breakMs = (answeredAt - sentAt) / 1e6;
            stats.breaking.record(breakMs);
            waiting = null;
            if (!miningDone) {
                remember("raw block broken");
                if (badSpots.containsKey(spot.pos())) dropSpot();
                return;
            }
            made++;
            stats.made++;
            failuresInRow = 0;
            if (slowdown > 0 && ++goodInRow >= SPEED_UP_AFTER) {
                goodInRow = 0;
                slowdown--;
                log.info("All goes well, the extra delay is now " + slowdown + " ticks");
            }
            remember("breaking confirmed");
            if (logCycles.get()) {
                log.info("#%d place %s break %.0fms | mined %dt at %.2f/t | cycle %.0fms | extra +%dt | %s".formatted(
                    made, placeMs < 0 ? "-" : "%.0fms".formatted(placeMs), breakMs, miningTicks, miningDelta,
                    (System.nanoTime() - cycleStartedAt) / 1e6, slowdown, inventory()));
            }
            cycleStartedAt = 0;
        } else if (late || acked && isOurs(state)) {
            fail(late ? "no answer to breaking" : "breaking was refused", false);
        }
    }

    private void fail(String reason, boolean refusedSpot) {
        waiting = null;
        mining = false;
        goodInRow = 0;
        failuresInRow++;
        stats.failures++;
        if (autoSlowdown.get()) slowdown = Math.min(MAX_SLOWDOWN, slowdown + 2);
        int pause = Math.min(MAX_BACKOFF, 10 << Math.min(failuresInRow - 1, 4));
        nextAction = tick + pause;
        remember("FAILED: " + reason);
        log.warn("Failed (%d in a row): %s | %s | pausing for %dt, extra delay +%dt | last actions: %s".formatted(
            failuresInRow, reason, spot == null ? "no spot" : spot.pos().toShortString(), pause, slowdown, lastActions(6)));
        if (failuresInRow == 5) warning("The server keeps refusing: %s. Trying on slowly.", reason);

        if (refusedSpot && spot != null && failuresInRow % FAILURES_PER_SPOT == 0) {
            log.info("Leaving the spot " + spot.pos().toShortString() + " for a while");
            badSpots.put(spot.pos(), tick + BAD_SPOT_TICKS);
            dropSpot();
        }
    }

    @EventHandler(priority = EventPriority.HIGH)
    private void onMovement(SendMovementPacketsEvent.Pre event) {
        if (world == null || world != mc.world || mc.player == null) return;
        if (finished != null) {
            collect();
            return;
        }
        if (!canWork()) {
            mining = false;
            stats.pausedTicks++;
            return;
        }
        String notReady = notReady();
        if (notReady != null) {
            idle(notReady);
            return;
        }

        if (spot != null && waiting == null && !keepSpot()) dropSpot();
        if (spot == null) {
            if (tick < nextSearch) return;
            nextSearch = tick + SEARCH_INTERVAL;
            spot = findSpot();
            if (spot == null) {
                noSpot();
                return;
            }
            watched = spot.pos();
            log.info("Spot %s (%s) on the %s side of %s, player at %.1f %.1f %.1f".formatted(spot.pos().toShortString(),
                world.getBlockState(spot.pos()).getBlock().getName().getString(), spot.side(),
                world.getBlockState(spot.support()).getBlock().getName().getString(), mc.player.getX(), mc.player.getY(), mc.player.getZ()));
        }
        if (aim == null || !aim.eye().equals(mc.player.getEyePos())) aim = aim(spot);
        if (aim == null) {
            if (waiting == null) dropSpot();
            return;
        }
        if (waiting == null && !mining && !isDone(world.getBlockState(spot.pos())) && prepare()) return;
        idleReason = null;

        // The look is held from placing to breaking: the same one serves for both,
        // so the server sees no turning back and forth.
        Aim current = aim;
        Rotations.rotate(current.yaw(), current.pitch(), 0, false, () -> act(current));
    }

    protected void idle(String reason) {
        if (reason.equals(idleReason)) return;
        idleReason = reason;
        log.info("Idle: " + reason);
        warning(reason);
    }

    protected boolean canWork() {
        return mc.interactionManager != null && mc.getCameraEntity() == mc.player && mc.player.isAlive()
            && !mc.player.isSpectator() && !mc.player.hasVehicle() && !mc.player.isUsingItem()
            && mc.player.getAbilities().allowModifyWorld && screenAllowsWork()
            && !mc.options.attackKey.isPressed() && !mc.options.useKey.isPressed();
    }

    /**
     * The player's own inventory may stay open, but not with a stack on the cursor: it might be the
     * tool or the last items to place, which would look like they ran out.
     */
    private boolean screenAllowsWork() {
        if (mc.currentScreen instanceof InventoryScreen) return mc.player.playerScreenHandler.getCursorStack().isEmpty();
        return !(mc.currentScreen instanceof HandledScreen);
    }

    /** Runs right after the look was sent. */
    private void act(Aim current) {
        if (!isActive() || spot == null || aim != current || !canWork()) return;

        BlockState state = world.getBlockState(spot.pos());
        if (mining) {
            mine(state);
            return;
        }
        if (waiting == Step.BREAK || waiting == Step.USE || waiting != null && waitForServer.get()) {
            stats.serverTicks++;
            return;
        }

        if (isRaw(state) && changesByHand() && change()) return;
        if (isOurs(state)) {
            if (!takeTool()) return;
            if (tick < nextAction || tick < sentTick + breakDelay.get() + slowdown) {
                stats.delayTicks++;
                return;
            }
            startMining(state);
        } else if (isEmpty(state) && waiting == null) {
            if (toolRequired() && bestTool(0, 36) < 0) {
                stopWithoutTool();
                return;
            }
            if (!takePlaceItems()) return;
            if (!roomForProduct()) {
                finish("The inventory is full, " + names.verb() + " " + made + ".");
                return;
            }
            if (tick < nextAction || tick < switchedAt + switchDelay.get() || tick < sentTick + placeDelay.get() + slowdown) {
                stats.delayTicks++;
                return;
            }
            place();
        }
    }

    private void place() {
        BlockHitResult hit = trace(aim);
        if (!hitsSupport(hit, spot)) {
            // Aimed at the block itself after the player moved: turn to the support, place next tick
            aim = aimAtSupport(spot);
            if (aim == null) dropSpot();
            return;
        }
        if (!isFree(spot.pos())) {
            log.info("The spot " + spot.pos().toShortString() + " is no longer usable");
            dropSpot();
            return;
        }

        sawPlaced = sawRaw = sawDone = sawGone = false;
        placeMs = -1;
        miningTicks = 0;
        sentSequence = -1;
        sentAt = System.nanoTime();
        if (!changesByHand()) cycleStartedAt = sentAt;
        else if (cycleStartedAt == 0) cycleStartedAt = sentAt; // it began with preparing
        sentTick = tick;
        ActionResult result;
        acting = true;
        try {
            result = mc.interactionManager.interactBlock(mc.player, Hand.MAIN_HAND, hit);
        } finally {
            acting = false;
        }
        if (sentSequence < 0) {
            fail("another module cancelled placing", false);
            return;
        }
        if (result instanceof ActionResult.Success success && success.swingSource() == ActionResult.SwingSource.CLIENT) {
            mc.player.swingHand(Hand.MAIN_HAND);
        }
        waiting = Step.PLACE;
        remember("place, sequence " + sentSequence + (result.isAccepted() ? "" : ", declined by the client"));
        if (changesByHand()) takeChanger();
        else takeTool(); // right away: Efficiency starts to work a tick later
    }

    /** Uses the changing item on the raw block. @return false if it has to be broken as it is */
    private boolean change() {
        BlockHitResult hit = trace(aim);
        if (hit.getType() != HitResult.Type.BLOCK || !hit.getBlockPos().equals(spot.pos())) {
            aim = null; // something got in the way, aim anew
            return true;
        }
        if (hit.getSide() == Direction.DOWN) return false; // the player moved below it
        if (!takeChanger()) return true;
        if (!ready(changeDelay())) return true;

        sawDone = false;
        sentSequence = -1;
        sentAt = System.nanoTime();
        sentTick = tick;
        ActionResult result;
        acting = true;
        try {
            result = mc.interactionManager.interactBlock(mc.player, Hand.MAIN_HAND, hit);
        } finally {
            acting = false;
        }
        if (sentSequence < 0) {
            fail("another module cancelled changing", false);
            return true;
        }
        if (result.isAccepted()) mc.player.swingHand(Hand.MAIN_HAND);
        waiting = Step.CHANGE;
        remember("change, sequence " + sentSequence + (result.isAccepted() ? "" : ", declined by the client"));
        takeTool(); // right away: Efficiency starts to work a tick later
        return true;
    }

    /** Uses the item in hand on what the player looks at, not on the spot, and waits for the answer. */
    protected final void useItem(String what) {
        using = what;
        sentSequence = -1;
        cycleStartedAt = sentAt = System.nanoTime();
        sentTick = tick;
        ActionResult result;
        acting = true;
        try {
            result = mc.interactionManager.interactItem(mc.player, Hand.MAIN_HAND);
        } finally {
            acting = false;
        }
        if (sentSequence < 0) {
            fail("another module cancelled " + what, false);
            return;
        }
        if (result.isAccepted()) mc.player.swingHand(Hand.MAIN_HAND);
        waiting = Step.USE;
        remember(what + ", sequence " + sentSequence + (result.isAccepted() ? "" : ", declined by the client"));
    }

    protected final boolean canUseItem() {
        return spot != null && waiting == null && !mining && canWork();
    }

    /** Whether the delays since the last step and since the last change of the slot are over. */
    protected final boolean ready(int delay) {
        if (tick >= nextAction && tick >= switchedAt + switchDelay.get() && tick >= sentTick + delay + slowdown) return true;
        stats.delayTicks++;
        return false;
    }

    private void startMining(BlockState state) {
        miningDelta = state.calcBlockBreakingDelta(mc.player, world, spot.pos());
        miningDone = isDone(state);
        miningTicks = 0;
        sawGone = false;
        if (waiting == null) sawPlaced = true; // it is there, even if the answer to placing came too late
        mining = true;
        mine(state);
    }

    private void mine(BlockState state) {
        if (isOurs(state)) {
            if (++miningTicks > MAX_MINING_TICKS) {
                fail("mining takes too long", false);
                return;
            }
            HitResult hit = trace(aim);
            if (hit.getType() != HitResult.Type.BLOCK || !((BlockHitResult) hit).getBlockPos().equals(spot.pos())) {
                mining = false;
                aim = null; // something got in the way, aim anew
                return;
            }
            if (!takeTool()) {
                mining = false;
                return;
            }
            stats.miningTicks++;
            sentAt = System.nanoTime();
            sentTick = tick;
            acting = true;
            try {
                BlockUtils.breakBlock(spot.pos(), true);
            } finally {
                acting = false;
            }
            if (miningTicks == 1) remember("break at %.2f/t, sequence %d".formatted(miningDelta, sentSequence));
            if (isOurs(world.getBlockState(spot.pos()))) return;
        }
        // Gone: by our own prediction, or the server has already removed it
        mining = false;
        waiting = Step.BREAK;
        if (miningTicks > 1) remember("broken after " + miningTicks + " ticks, sequence " + sentSequence);
    }

    // Items

    /** @return whether a tool is in hand */
    private boolean takeTool() {
        int slot = bestTool(0, 9);
        if (slot < 0) {
            int stored = bestTool(9, 36);
            if (stored < 0) {
                if (!toolRequired()) return true;
                stopWithoutTool();
                return false;
            }
            moveToHotbar(stored, names.tool());
            return false;
        }
        return select(slot, names.tool());
    }

    private int bestTool(int from, int to) {
        BlockState target = toolTarget();
        int best = -1;
        double bestSpeed = 0;
        for (int slot = from; slot < to; slot++) {
            ItemStack stack = stack(slot);
            if (!isTool(stack)) continue;
            if (stack.isDamageable() && stack.getMaxDamage() - stack.getDamage() <= minDurability.get()) continue;
            double speed = BlockUtils.getBreakDelta(slot, target);
            if (speed > bestSpeed) {
                bestSpeed = speed;
                best = slot;
            }
        }
        return best;
    }

    /** @return whether items to place are in hand; keeps to one kind while it lasts */
    private boolean takePlaceItems() {
        Predicate<ItemStack> same = stack -> lastPlaced != null && stack.isOf(lastPlaced) && isPlaceItem(stack);
        int slot = find(same, 0, 9);
        if (slot < 0) slot = find(this::isPlaceItem, 0, 9);
        if (slot < 0) {
            int stored = find(same, 9, 36);
            if (stored < 0) stored = find(this::isPlaceItem, 9, 36);
            if (stored >= 0) moveToHotbar(stored, names.placeItems());
            else if (tick >= nextAction) finish("No " + names.placeItems() + " left, " + names.verb() + " " + made + ".");
            return false;
        }
        lastPlaceSlot = slot;
        lastPlaced = stack(slot).getItem();
        return select(slot, names.placeItems());
    }

    /**
     * Whether the next drop will find room: the drops still lying close by have to fit too. The stack
     * in hand counts as room, since its slot is freed once it is used up.
     */
    private boolean roomForProduct() {
        ItemStack hand = mc.player.getMainHandStack();
        Item product = productOf(hand.getItem());
        int max = product.getMaxCount();
        int capacity = hand.getCount();
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = stack(slot);
            if (stack.isEmpty()) capacity += max;
            else if (stack.isOf(product)) capacity += Math.max(0, max - stack.getCount());
        }
        int lying = 0;
        for (ItemEntity drop : world.getEntitiesByClass(ItemEntity.class, mc.player.getBoundingBox().expand(PENDING_RADIUS),
            drop -> drop.isAlive() && drop.getStack().isOf(product))) lying += drop.getStack().getCount();
        return lying < capacity;
    }

    /** @return whether the slot is selected; waits while another module is busy with the inventory */
    protected boolean select(int slot, String what) {
        if (mc.player.getInventory().selectedSlot == slot) return true;
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return false;
        InvUtils.swap(slot, false);
        switchedAt = tick;
        remember("slot " + slot + ", " + what);
        return true;
    }

    protected void moveToHotbar(int from, String what) {
        if (tick < nextAction) return;
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler || !mc.player.playerScreenHandler.getCursorStack().isEmpty()) return;
        int to = spareHotbarSlot();
        if (to < 0) {
            stop("Free a hotbar slot for the " + what + ".");
            return;
        }
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return;
        InvUtils.quickSwap().fromId(to).to(from);
        nextAction = tick + inventoryDelay.get();
        stats.swaps++;
        remember("moved " + what + " from slot " + from + " to " + to);
        log.info("Moved " + what + " from the inventory slot " + from + " to the hotbar slot " + to + " | " + inventory());
    }

    /** A hotbar slot whose item can go to the inventory instead: empty, the product or plain blocks. */
    private int spareHotbarSlot() {
        if (lastPlaceSlot >= 0 && isSpare(stack(lastPlaceSlot))) return lastPlaceSlot;
        int empty = find(ItemStack::isEmpty, 0, 9);
        if (empty >= 0) return empty;
        int product = find(this::isProduct, 0, 9);
        if (product >= 0) return product;
        for (int slot = 0; slot < 9; slot++) {
            ItemStack stack = stack(slot);
            if (stack.getItem() instanceof BlockItem item && !(item.getBlock() instanceof ShulkerBoxBlock) && !isPlaceItem(stack)) return slot;
        }
        return find(this::isSpareItem, 0, 9);
    }

    private boolean isSpare(ItemStack stack) {
        return stack.isEmpty() || isProduct(stack);
    }

    protected int find(Predicate<ItemStack> filter, int from, int to) {
        for (int slot = from; slot < to; slot++) {
            if (filter.test(stack(slot))) return slot;
        }
        return -1;
    }

    protected ItemStack stack(int slot) {
        return mc.player.getInventory().getStack(slot);
    }

    protected int count(Predicate<ItemStack> filter) {
        int count = 0;
        for (int slot = 0; slot < 36; slot++) if (filter.test(stack(slot))) count += stack(slot).getCount();
        return count;
    }

    private void stopWithoutTool() {
        finish("No " + names.tool() + " with more than " + minDurability.get() + " durability left.");
    }

    protected void stop(String reason) {
        log.info("Stopping: " + reason);
        info(reason);
        toggle();
    }

    // Collecting

    /** The work is over: pick up the drops, then turn off. */
    protected void finish(String reason) {
        if (made == 0) {
            stop(reason);
            return;
        }
        finished = reason;
        collectSince = tick;
        collectCenter = spot == null ? mc.player.getPos() : Vec3d.ofCenter(spot.pos());
        log.info("Work is over: " + reason + " Collecting the last " + names.product() + " | " + inventory());
    }

    private void collect() {
        if (!mc.player.isAlive()) {
            stop(finished);
            return;
        }
        List<ItemEntity> drops = world.getEntitiesByClass(ItemEntity.class, Box.of(collectCenter, 1, 1, 1).expand(COLLECT_RADIUS),
            drop -> drop.isAlive() && isProduct(drop.getStack()));
        long elapsed = tick - collectSince;
        if (elapsed < COLLECT_WAIT) return;

        String problem = null;
        if (!drops.isEmpty()) {
            boolean room = false;
            for (int slot = 0; slot < 36 && !room; slot++) {
                ItemStack stack = stack(slot);
                room = stack.isEmpty() || isProduct(stack) && stack.getCount() < stack.getMaxCount();
            }
            if (!room) problem = "the inventory is full";
            else if (!collectLeftovers.get()) problem = "collect-leftovers is off";
            else if (elapsed >= COLLECT_LIMIT) problem = "it takes too long";
        }
        ItemEntity target = drops.isEmpty() || problem != null ? null : nextDrop(drops);
        if (target == null) {
            endCollecting(drops, problem == null ? "can't get to them" : problem);
            return;
        }

        if (target != collectTarget) {
            collectTarget = target;
            collectTargetSince = tick;
            log.info("Walking to " + target.getStack().getCount() + " " + names.product() + " at " + target.getBlockPos().toShortString());
        } else if (tick - collectTargetSince >= COLLECT_ITEM_LIMIT) {
            log.warn("Couldn't pick up the " + names.product() + " at " + target.getBlockPos().toShortString());
            unreachable.add(target.getId());
            stopWalking();
            return;
        }
        if (!walkTo(target)) {
            log.info("No safe straight way to the " + names.product() + " at " + target.getBlockPos().toShortString());
            unreachable.add(target.getId());
            stopWalking();
        }
    }

    /**
     * Walks straight to the drop with the movement keys. Nothing is ever broken, unlike with a pathfinder:
     * it gives up in front of a drop of more than 2 blocks or lava, and a wall it can't jump over runs
     * out the time for the drop.
     */
    private boolean walkTo(ItemEntity target) {
        Vec3d feet = mc.player.getPos();
        if (target.getPos().subtract(feet).horizontalLength() < 0.3) {
            stopWalking();
            return true;
        }
        float yaw = (float) Rotations.getYaw(target.getPos());
        BlockPos ahead = BlockPos.ofFloored(feet.add(Vec3d.fromPolar(0, yaw).multiply(0.8)));
        if (dangerous(ahead)) return false;
        mc.player.setYaw(yaw);
        mc.options.forwardKey.setPressed(true);
        // Steps up a block, and keeps afloat in water
        mc.options.jumpKey.setPressed(mc.player.horizontalCollision && mc.player.isOnGround() || mc.player.isTouchingWater());
        walking = true;
        return true;
    }

    private boolean dangerous(BlockPos ahead) {
        if (world.getFluidState(ahead).isIn(FluidTags.LAVA)) return true;
        for (int down = 1; down <= 3; down++) {
            BlockPos pos = ahead.down(down);
            if (world.getFluidState(pos).isIn(FluidTags.LAVA)) return true;
            if (!world.getBlockState(pos).getCollisionShape(world, pos).isEmpty() || world.getFluidState(pos).isIn(FluidTags.WATER)) return false;
        }
        return true; // a fall of more than 2 blocks
    }

    /** Keeps to the same drop until it is picked up or given up. */
    private ItemEntity nextDrop(List<ItemEntity> drops) {
        if (collectTarget != null && drops.contains(collectTarget) && !unreachable.contains(collectTarget.getId())) return collectTarget;
        return drops.stream()
            .filter(drop -> !unreachable.contains(drop.getId()) && !world.getFluidState(drop.getBlockPos()).isIn(FluidTags.LAVA)
                && Math.abs(drop.getY() - mc.player.getY()) <= 2)
            .min(Comparator.comparingDouble(drop -> drop.squaredDistanceTo(mc.player))).orElse(null);
    }

    private void endCollecting(List<ItemEntity> drops, String problem) {
        int lying = drops.stream().mapToInt(drop -> drop.getStack().getCount()).sum();
        int collected = count(this::isProduct) - productAtStart;
        log.info("Collected %d of %d %s, %d missing, %d still lying nearby%s".formatted(
            collected, made, names.verb(), Math.max(0, made - collected), lying, lying > 0 ? ": " + problem : ""));
        if (lying > 0) warning("%d %s are left on the ground: %s.", lying, names.product(), problem);
        stop(finished);
    }

    private void stopWalking() {
        if (!walking) return;
        walking = false;
        // Back to what the keyboard really holds
        KeyBinding.updatePressedStates();
    }

    // The spot

    protected double reach() {
        return Math.min(range.get(), mc.player.getBlockInteractionRange());
    }

    private void dropSpot() {
        if (spot != null && isOurs(world.getBlockState(spot.pos()))) {
            log.warn("A block is left behind at " + spot.pos().toShortString());
        }
        spot = null;
        aim = null;
        watched = null;
        mining = false;
        nextSearch = Math.max(nextSearch, tick + 1);
    }

    private boolean keepSpot() {
        boolean near = mc.player.getEyePos().distanceTo(Vec3d.ofCenter(spot.pos())) <= reach() + 1;
        return near && (isOurs(world.getBlockState(spot.pos())) || isFree(spot.pos()));
    }

    private Spot findSpot() {
        badSpots.values().removeIf(until -> until <= tick);
        Vec3d eye = mc.player.getEyePos();
        Vec3d feet = mc.player.getPos();
        Vec3d look = Vec3d.fromPolar(0, mc.player.getYaw());
        double reach = reach();
        Spot best = null;
        double bestScore = Double.MAX_VALUE;

        for (BlockPos mutable : BlockPos.iterate(BlockPos.ofFloored(eye.add(-reach, -reach, -reach)), BlockPos.ofFloored(eye.add(reach, reach, reach)))) {
            if (!isFree(mutable)) continue;
            Vec3d offset = Vec3d.ofBottomCenter(mutable).subtract(feet);
            // The drop has to land next to the player; among equal spots prefer the one in front
            double score = offset.lengthSquared() - 0.3 * offset.multiply(1, 0, 1).normalize().dotProduct(look);
            BlockPos below = mutable.down();
            if (!world.getBlockState(below).isSideSolidFullSquare(world, below, Direction.UP)) score += 6;
            score += spotPenalty(mutable, world.getBlockState(mutable));
            if (score >= bestScore) continue;

            BlockPos pos = mutable.toImmutable();
            for (Direction side : SUPPORT_SIDES) {
                BlockPos support = pos.offset(side.getOpposite());
                BlockState base = world.getBlockState(support);
                if (!base.isSideSolidFullSquare(world, support, side) || BlockUtils.isClickable(base.getBlock())) continue;
                Spot candidate = new Spot(pos, support, side);
                if (aimAtSupport(candidate) == null) continue;
                best = candidate;
                bestScore = score;
                break;
            }
        }
        return best;
    }

    private boolean isFree(BlockPos pos) {
        if (badSpots.containsKey(pos) || !world.isInBuildLimit(pos) || !world.getWorldBorder().contains(pos)) return false;
        BlockState state = world.getBlockState(pos);
        if (!isEmpty(state) || !world.canPlace(placeState(), pos, ShapeContext.absent())) return false;
        for (Direction side : Direction.values()) {
            if (world.getFluidState(pos.offset(side)).isIn(FluidTags.LAVA)) return false; // would burn the drop
        }
        return spotAllowed(pos, state);
    }

    private Aim aim(Spot spot) {
        return isOurs(world.getBlockState(spot.pos())) ? aimAtBlock(spot) : aimAtSupport(spot);
    }

    /** A look at the support's face. The block then appears on the same line, so it can be broken without turning. */
    protected Aim aimAtSupport(Spot spot) {
        Vec3d normal = Vec3d.of(spot.side().getVector());
        Vec3d face = Vec3d.ofCenter(spot.support()).add(normal.multiply(0.5));
        if (mc.player.getEyePos().subtract(face).dotProduct(normal) <= 0) return null;
        for (double u : FACE_SAMPLES) {
            for (double v : FACE_SAMPLES) {
                Vec3d shift = switch (spot.side().getAxis()) {
                    case X -> new Vec3d(0, u - 0.5, v - 0.5);
                    case Y -> new Vec3d(u - 0.5, 0, v - 0.5);
                    case Z -> new Vec3d(u - 0.5, v - 0.5, 0);
                };
                Aim candidate = lookAt(face.add(shift));
                BlockHitResult hit = trace(candidate);
                if (hitsSupport(hit, spot)) return candidate;
            }
        }
        return null;
    }

    protected static boolean hitsSupport(BlockHitResult hit, Spot spot) {
        return hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(spot.support()) && hit.getSide() == spot.side();
    }

    private Aim aimAtBlock(Spot spot) {
        for (double x : FACE_SAMPLES) {
            for (double y : FACE_SAMPLES) {
                for (double z : FACE_SAMPLES) {
                    Aim candidate = lookAt(Vec3d.of(spot.pos()).add(x, y, z));
                    BlockHitResult hit = trace(candidate);
                    if (hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(spot.pos())) return candidate;
                }
            }
        }
        return null;
    }

    protected Aim lookAt(Vec3d point) {
        return new Aim(mc.player.getEyePos(), (float) Rotations.getYaw(point), (float) Rotations.getPitch(point));
    }

    protected BlockHitResult trace(Aim aim) {
        return trace(aim, RaycastContext.FluidHandling.NONE);
    }

    protected BlockHitResult trace(Aim aim, RaycastContext.FluidHandling fluids) {
        Vec3d eye = mc.player.getEyePos();
        Vec3d end = eye.add(Vec3d.fromPolar(aim.pitch(), aim.yaw()).multiply(reach()));
        return world.raycast(new RaycastContext(eye, end, RaycastContext.ShapeType.OUTLINE, fluids, mc.player));
    }

    // Logging

    private String tuning() {
        return "range=%.1f place=%dt break=%dt switch=%dt inventory=%dt wait-for-server=%s timeout=%dt auto-slowdown=%s%s".formatted(
            range.get(), placeDelay.get(), breakDelay.get(), switchDelay.get(), inventoryDelay.get(),
            waitForServer.get(), timeout.get(), autoSlowdown.get(), extraTuning());
    }

    private String inventory() {
        if (mc.player == null) return "no player";
        int raw = 0, product = 0, free = 0;
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = stack(slot);
            if (stack.isEmpty()) free++;
            else if (isPlaceItem(stack)) raw += stack.getCount();
            else if (isProduct(stack)) product += stack.getCount();
        }
        return names.placeItems() + " " + raw + " " + names.product() + " " + product + " free slots " + free;
    }

    /** Kept for the log of a failure or a kick. */
    protected void remember(String action) {
        if (recent.size() >= RECENT_LINES) recent.removeFirst();
        recent.addLast("t%d %.2fs %s".formatted(tick, (System.nanoTime() - startedAt) / 1e9, action));
    }

    private String lastActions(int count) {
        return String.join("; ", recent.stream().skip(Math.max(0, recent.size() - count)).toList());
    }

    private final class Stats {
        final long since = System.nanoTime();
        final Timings place = new Timings();
        final Timings breaking = new Timings();
        final Timings use = new Timings();
        final Timings change = new Timings();
        int ticks, pausedTicks, serverTicks, delayTicks, miningTicks;
        int made, failures, setbacks, swaps;
        int packetsTotal, packetsMax;

        void tick() {
            if (++ticks % 20 != 0) return;
            int second = packets.getAndSet(0);
            packetsTotal += second;
            packetsMax = Math.max(packetsMax, second);
        }

        double seconds() {
            return (System.nanoTime() - since) / 1e9;
        }

        boolean busy() {
            return made > 0 || failures > 0 || setbacks > 0 || serverTicks > 0 || miningTicks > 0;
        }

        String summary(String title) {
            double seconds = Math.max(0.001, seconds());
            int wholeSeconds = Math.max(1, ticks / 20);
            return String.format(Locale.ROOT,
                "%s %.0fs | %s %d (%.2f/s) | failures %d setbacks %d | packets/s avg %d max %d | answer avg/max ms: place %s break %s%s | "
                    + "ticks %d: server %d delays %d mining %d paused %d | inventory moves %d | extra +%dt | in all %d, %s",
                title, seconds, names.verb(), made, made / seconds, failures, setbacks, packetsTotal / wholeSeconds, packetsMax,
                place, breaking, changesByHand() ? " use " + use + " change " + change : "", ticks, serverTicks, delayTicks, miningTicks, pausedTicks, swaps, slowdown, PlaceBreakModule.this.made, inventory());
        }
    }

    private static final class Timings {
        private int count;
        private double total, max;

        void record(double ms) {
            count++;
            total += ms;
            max = Math.max(max, ms);
        }

        @Override
        public String toString() {
            return count == 0 ? "-" : String.format(Locale.ROOT, "%.0f/%.0f", total / count, max);
        }
    }
}
