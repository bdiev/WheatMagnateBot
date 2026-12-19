package dev.onfocus.addon.modules;

import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.events.entity.player.SendMovementPacketsEvent;
import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.pathing.NopPathManager;
import meteordevelopment.meteorclient.pathing.PathManagers;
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
import net.minecraft.block.Blocks;
import net.minecraft.block.ShapeContext;
import net.minecraft.block.ShulkerBoxBlock;
import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.client.network.ClientPlayNetworkHandler;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.BlockItem;
import net.minecraft.item.HoeItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.network.DisconnectionInfo;
import net.minecraft.network.packet.c2s.play.PlayerActionC2SPacket;
import net.minecraft.network.packet.c2s.play.PlayerInteractBlockC2SPacket;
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

/**
 * Dries wet sponges in the Nether: places one next to the player, where it dries at once, breaks it
 * with a hoe and starts over. One sponge is handled at a time and, by default, every step waits for
 * the server's answer, so the pace follows the ping. Each refusal makes it slow down by itself.
 * <p>
 * Since 1.21 Efficiency is an attribute that the server applies a tick after the hoe is in hand, so
 * the hoe is taken right after placing, not right before breaking.
 */
public class SpongeDryer extends Module {
    private static final double[] FACE_SAMPLES = {0.5, 0.25, 0.75};
    private static final int SEARCH_INTERVAL = 10;
    private static final int SETBACK_PAUSE = 20;
    private static final int MAX_BACKOFF = 100;
    private static final int FAILURES_PER_SPOT = 3;
    private static final int BAD_SPOT_TICKS = 200;
    private static final int MAX_MINING_TICKS = 100;
    private static final int MAX_SLOWDOWN = 20;
    private static final int SPEED_UP_AFTER = 20;
    private static final int RECENT_LINES = 40;
    /** The last drops are picked up on the spot first: a fresh one merges into the pile and delays the whole pile. */
    private static final int COLLECT_WAIT = 40;
    private static final int COLLECT_LIMIT = 600;
    private static final int COLLECT_ITEM_LIMIT = 100;
    private static final int COLLECT_RADIUS = 8;
    private static final ModuleLog LOG = new ModuleLog("sponge-dryer", "SpongeDryer");

    private final SettingGroup general = settings.getDefaultGroup();
    private final SettingGroup timing = settings.createGroup("Timing");
    private final SettingGroup logging = settings.createGroup("Logging");

    private final Setting<Double> range = general.add(new DoubleSetting.Builder()
        .name("range").description("How far from your eyes the sponge may be placed. The spot closest to your feet is used, so the dry sponges are picked up.")
        .defaultValue(4).range(1, 6).sliderRange(1, 6).build());
    private final Setting<Integer> minDurability = general.add(new IntSetting.Builder()
        .name("min-durability").description("Doesn't use a hoe with this much durability left or less.")
        .defaultValue(10).range(0, 500).sliderRange(0, 100).build());
    private final Setting<Boolean> collectLeftovers = general.add(new BoolSetting.Builder()
        .name("collect-leftovers").description("After the last sponge walks to the dry ones still lying within 8 blocks. Needs Baritone; without it only waits for those in pickup range.")
        .defaultValue(true).build());

    private final Setting<Integer> placeDelay = timing.add(new IntSetting.Builder()
        .name("place-delay").description("Minimum ticks from breaking a sponge to placing the next one.")
        .defaultValue(1).range(0, 40).sliderRange(0, 20).build());
    private final Setting<Integer> breakDelay = timing.add(new IntSetting.Builder()
        .name("break-delay").description("Minimum ticks from placing a sponge to breaking it. Below 2 the hoe's Efficiency may not work yet.")
        .defaultValue(2).range(1, 40).sliderRange(1, 20).build());
    private final Setting<Integer> switchDelay = timing.add(new IntSetting.Builder()
        .name("switch-delay").description("Minimum ticks from taking the sponges in hand to placing one.")
        .defaultValue(1).range(0, 20).sliderRange(0, 10).build());
    private final Setting<Integer> inventoryDelay = timing.add(new IntSetting.Builder()
        .name("inventory-delay").description("Ticks to wait after moving a stack from the inventory to the hotbar.")
        .defaultValue(6).range(1, 60).sliderRange(1, 20).build());
    private final Setting<Boolean> waitForServer = timing.add(new BoolSetting.Builder()
        .name("wait-for-server").description("Breaks the sponge only once the server has confirmed it was placed. Off is faster on a high ping, but riskier. Breaking is always confirmed.")
        .defaultValue(true).build());
    private final Setting<Integer> timeout = timing.add(new IntSetting.Builder()
        .name("timeout").description("Ticks to wait for the server's answer before counting the step as failed.")
        .defaultValue(40).range(10, 200).sliderRange(10, 100).build());
    private final Setting<Boolean> autoSlowdown = timing.add(new BoolSetting.Builder()
        .name("auto-slowdown").description("Adds 2 ticks to the delays after every failure and takes them back one by one while all goes well.")
        .defaultValue(true).build());

    private final Setting<Boolean> logCycles = logging.add(new BoolSetting.Builder()
        .name("log-cycles").description("Logs every dried sponge with its timings to onfocus/logs/sponge-dryer.log.")
        .defaultValue(true).build());
    private final Setting<Integer> summaryInterval = logging.add(new IntSetting.Builder()
        .name("summary-interval").description("Seconds between the summaries in the log: speed, response times, packets per second, failures.")
        .defaultValue(10).range(5, 300).sliderRange(5, 60).build());

    private enum Step { PLACE, BREAK }

    private record Spot(BlockPos pos, BlockPos support, Direction side) {}
    private record Aim(Vec3d eye, float yaw, float pitch) {}

    private ClientWorld world;
    private Spot spot;
    private Aim aim;
    private final Map<BlockPos, Long> badSpots = new HashMap<>();
    private long tick;
    private long nextAction;
    private long nextSearch;
    private long switchedAt;
    private int lastSpongeSlot = -1;
    private String idleReason;

    /** The step sent to the server and not answered yet. */
    private Step waiting;
    private long sentTick;
    private long sentAt;
    private long cycleStartedAt;
    private boolean mining;
    private int miningTicks;
    private float miningDelta;
    private double placeMs;

    private boolean acting;
    private int sentSequence;

    // Written on the network thread
    private volatile BlockPos watched;
    private volatile int ackedSequence;
    private volatile boolean sawDry;
    private volatile boolean sawAir;
    private volatile long answeredAt;
    private volatile boolean setback;
    private final AtomicInteger packets = new AtomicInteger();

    /** Why the work is over, while the last dry sponges are being picked up. */
    private String finished;
    private long collectSince;
    private Vec3d collectCenter;
    private ItemEntity collectTarget;
    private long collectTargetSince;
    private boolean walking;
    private final Set<Integer> unreachable = new HashSet<>();

    private int dried;
    private int dryAtStart;
    private int failuresInRow;
    private int goodInRow;
    private int slowdown;
    private final ArrayDeque<String> recent = new ArrayDeque<>();
    private long startedAt;
    private String tuning;
    private Stats stats;

    public SpongeDryer() {
        super(OnFocusAddon.CATEGORY, "sponge-dryer", "Dries wet sponges in the Nether: places them one by one and breaks them with a hoe.");
    }

    @Override
    public void onActivate() {
        startedAt = System.nanoTime();
        dried = 0;
        dryAtStart = mc.player == null ? 0 : count(Items.SPONGE);
        failuresInRow = goodInRow = slowdown = 0;
        recent.clear();
        tuning = tuning();
        LOG.info("Started | " + tuning + " | " + inventory());
        reset();
    }

    @Override
    public void onDeactivate() {
        if (stats != null) LOG.info(stats.summary("Last"));
        stats = null;
        LOG.info("Stopped after %.0fs | dried %d | %s".formatted((System.nanoTime() - startedAt) / 1e9, dried, inventory()));
        logDisconnect();
        reset();
        watched = null;
    }

    @Override
    public String getInfoString() {
        return slowdown > 0 ? dried + " (+" + slowdown + "t)" : Integer.toString(dried);
    }

    private void reset() {
        stopWalking();
        finished = null;
        collectTarget = null;
        unreachable.clear();
        world = mc.world;
        spot = null;
        aim = null;
        badSpots.clear();
        tick = nextAction = nextSearch = switchedAt = sentTick = 0;
        lastSpongeSlot = -1;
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
        LOG.warn("DISCONNECTED: " + (reason == null ? "no reason given" : reason.reason().getString())
            + " | packets in the last second: " + packets.get() + " | " + tuning
            + "\nLast actions:\n  " + String.join("\n  ", recent));
    }

    // Server answers

    @EventHandler
    private void onSend(PacketEvent.Send event) {
        if (!acting || !mc.isOnThread()) return;
        if (event.packet instanceof PlayerInteractBlockC2SPacket packet) sentSequence = packet.getSequence();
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
        if (state.isOf(Blocks.SPONGE)) {
            answeredAt = System.nanoTime();
            sawDry = true;
        } else if (state.isAir()) {
            answeredAt = System.nanoTime();
            sawAir = true;
        }
    }

    // Ticking

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.world == null || mc.player == null || mc.interactionManager == null) return;
        if (world != mc.world) {
            LOG.info("The world changed");
            reset();
        }
        tick++;
        stats.tick();

        if (tick % 20 == 0) {
            String now = tuning();
            if (mc.currentScreen == null && !now.equals(tuning)) {
                LOG.info(stats.summary("Before the change"));
                LOG.info("Settings changed | " + now);
                tuning = now;
                stats = new Stats();
            } else if (stats.seconds() >= summaryInterval.get()) {
                if (stats.busy()) LOG.info(stats.summary("Summary"));
                stats = new Stats();
            }
        }

        if (setback) {
            setback = false;
            stats.setbacks++;
            mining = false;
            nextAction = Math.max(nextAction, tick + SETBACK_PAUSE);
            LOG.warn("The server moved the player, pausing for " + SETBACK_PAUSE + " ticks");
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

        if (waiting == Step.PLACE) {
            if (sawDry || acked && state.isOf(Blocks.SPONGE)) {
                placeMs = (answeredAt - sentAt) / 1e6;
                stats.place.record(placeMs);
                waiting = null;
                sawDry = true;
                remember("placing confirmed");
            } else if (late) {
                fail(state.isOf(Blocks.WET_SPONGE) && acked ? "the sponge stayed wet" : "no answer to placing", false);
            } else if (acked && !isSponge(state)) {
                fail("placing was refused, the server has " + state.getBlock().getName().getString(), true);
            }
            return;
        }

        if (sawAir || acked && state.isAir()) {
            // Without wait-for-server a refused placement also leaves air behind
            if (!sawDry) {
                fail("placing was refused", true);
                return;
            }
            double breakMs = (answeredAt - sentAt) / 1e6;
            stats.breaking.record(breakMs);
            waiting = null;
            dried++;
            stats.dried++;
            failuresInRow = 0;
            if (slowdown > 0 && ++goodInRow >= SPEED_UP_AFTER) {
                goodInRow = 0;
                slowdown--;
                LOG.info("All goes well, the extra delay is now " + slowdown + " ticks");
            }
            remember("breaking confirmed");
            if (logCycles.get()) {
                LOG.info("#%d place %s break %.0fms | mined %dt at %.2f/t | cycle %.0fms | extra +%dt | %s".formatted(
                    dried, placeMs < 0 ? "-" : "%.0fms".formatted(placeMs), breakMs, miningTicks, miningDelta,
                    (System.nanoTime() - cycleStartedAt) / 1e6, slowdown, inventory()));
            }
        } else if (late || acked && isSponge(state)) {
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
        LOG.warn("Failed (%d in a row): %s | %s | pausing for %dt, extra delay +%dt | last actions: %s".formatted(
            failuresInRow, reason, spot == null ? "no spot" : spot.pos().toShortString(), pause, slowdown, lastActions(6)));
        if (failuresInRow == 5) warning("The server keeps refusing: %s. Trying on slowly.", reason);

        if (refusedSpot && spot != null && failuresInRow % FAILURES_PER_SPOT == 0) {
            LOG.info("Leaving the spot " + spot.pos().toShortString() + " for a while");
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
        if (!world.getDimension().ultrawarm()) {
            idle("Sponges dry only in the Nether, waiting for it.");
            return;
        }

        if (spot != null && waiting == null && !keepSpot()) dropSpot();
        if (spot == null) {
            if (tick < nextSearch) return;
            nextSearch = tick + SEARCH_INTERVAL;
            spot = findSpot();
            if (spot == null) {
                idle("No free spot for a sponge within reach. Stand on solid ground with a free block next to you.");
                return;
            }
            watched = spot.pos();
            LOG.info("Spot %s on the %s side of %s, player at %.1f %.1f %.1f".formatted(spot.pos().toShortString(), spot.side(),
                world.getBlockState(spot.support()).getBlock().getName().getString(), mc.player.getX(), mc.player.getY(), mc.player.getZ()));
        }
        if (aim == null || !aim.eye().equals(mc.player.getEyePos())) aim = aim(spot);
        if (aim == null) {
            if (waiting == null) dropSpot();
            return;
        }
        idleReason = null;

        // The look is held during the whole work: the same one serves for placing and breaking,
        // so the server sees no turning back and forth.
        Aim current = aim;
        Rotations.rotate(current.yaw(), current.pitch(), 0, false, () -> act(current));
    }

    private void idle(String reason) {
        if (reason.equals(idleReason)) return;
        idleReason = reason;
        LOG.info("Idle: " + reason);
        warning(reason);
    }

    private boolean canWork() {
        return mc.interactionManager != null && mc.getCameraEntity() == mc.player && mc.player.isAlive()
            && !mc.player.isSpectator() && !mc.player.hasVehicle() && !mc.player.isUsingItem()
            && mc.player.getAbilities().allowModifyWorld && !(mc.currentScreen instanceof HandledScreen)
            && !mc.options.attackKey.isPressed() && !mc.options.useKey.isPressed();
    }

    /** Runs right after the look was sent. */
    private void act(Aim current) {
        if (!isActive() || spot == null || aim != current || !canWork()) return;

        BlockState state = world.getBlockState(spot.pos());
        if (mining) {
            mine(state);
            return;
        }
        if (waiting == Step.BREAK || waiting == Step.PLACE && waitForServer.get()) {
            stats.serverTicks++;
            return;
        }

        if (isSponge(state)) {
            if (!takeHoe()) return;
            if (tick < nextAction || tick < sentTick + breakDelay.get() + slowdown) {
                stats.delayTicks++;
                return;
            }
            startMining(state);
        } else if (state.isAir() && waiting == null) {
            if (bestHoe(0, 36) < 0) {
                stopWithoutHoe();
                return;
            }
            if (!takeSponges()) return;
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
            // Aimed at the sponge itself after the player moved: turn to the support, place next tick
            aim = aimAtSupport(spot);
            if (aim == null) dropSpot();
            return;
        }
        if (!world.canPlace(Blocks.WET_SPONGE.getDefaultState(), spot.pos(), ShapeContext.absent())) {
            LOG.info("The spot " + spot.pos().toShortString() + " is blocked");
            dropSpot();
            return;
        }

        sawDry = sawAir = false;
        placeMs = -1;
        miningTicks = 0;
        sentSequence = -1;
        cycleStartedAt = sentAt = System.nanoTime();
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
        takeHoe(); // right away: Efficiency starts to work a tick later
    }

    private void startMining(BlockState state) {
        miningDelta = state.calcBlockBreakingDelta(mc.player, world, spot.pos());
        miningTicks = 0;
        sawAir = false;
        if (waiting == null) sawDry = true; // it is there, even if the answer to placing came too late
        mining = true;
        mine(state);
    }

    private void mine(BlockState state) {
        if (isSponge(state)) {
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
            if (!takeHoe()) {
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
            if (isSponge(world.getBlockState(spot.pos()))) return;
        }
        // Gone: by our own prediction, or the server has already removed it
        mining = false;
        waiting = Step.BREAK;
        if (miningTicks > 1) remember("broken after " + miningTicks + " ticks, sequence " + sentSequence);
    }

    // Items

    /** @return whether a hoe is in hand */
    private boolean takeHoe() {
        int slot = bestHoe(0, 9);
        if (slot < 0) {
            int stored = bestHoe(9, 36);
            if (stored < 0) {
                stopWithoutHoe();
                return false;
            }
            moveToHotbar(stored, "hoe");
            return false;
        }
        select(slot, "hoe");
        return true;
    }

    private int bestHoe(int from, int to) {
        BlockState sponge = Blocks.SPONGE.getDefaultState();
        int best = -1;
        double bestSpeed = 0;
        for (int slot = from; slot < to; slot++) {
            ItemStack stack = stack(slot);
            if (!(stack.getItem() instanceof HoeItem)) continue;
            if (stack.isDamageable() && stack.getMaxDamage() - stack.getDamage() <= minDurability.get()) continue;
            double speed = BlockUtils.getBreakDelta(slot, sponge);
            if (speed > bestSpeed) {
                bestSpeed = speed;
                best = slot;
            }
        }
        return best;
    }

    /** @return whether wet sponges are in hand */
    private boolean takeSponges() {
        int slot = find(Items.WET_SPONGE, 0, 9);
        if (slot < 0) {
            int stored = find(Items.WET_SPONGE, 9, 36);
            if (stored >= 0) moveToHotbar(stored, "wet sponges");
            else if (tick >= nextAction) finish("No wet sponges left, dried " + dried + ".");
            return false;
        }
        lastSpongeSlot = slot;
        select(slot, "wet sponges");
        return true;
    }

    private void select(int slot, String what) {
        if (mc.player.getInventory().selectedSlot == slot) return;
        InvUtils.swap(slot, false);
        switchedAt = tick;
        remember("slot " + slot + ", " + what);
    }

    private void moveToHotbar(int from, String what) {
        if (tick < nextAction) return;
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler || !mc.player.playerScreenHandler.getCursorStack().isEmpty()) return;
        int to = spareHotbarSlot();
        if (to < 0) {
            stop("Free a hotbar slot for the " + what + ".");
            return;
        }
        InvUtils.quickSwap().fromId(to).to(from);
        nextAction = tick + inventoryDelay.get();
        stats.swaps++;
        remember("moved " + what + " from slot " + from + " to " + to);
        LOG.info("Moved " + what + " from the inventory slot " + from + " to the hotbar slot " + to + " | " + inventory());
    }

    /** A hotbar slot whose item can go to the inventory instead: empty, dry sponges or plain blocks. */
    private int spareHotbarSlot() {
        if (lastSpongeSlot >= 0 && isSpare(stack(lastSpongeSlot))) return lastSpongeSlot;
        int empty = find(Items.AIR, 0, 9);
        if (empty >= 0) return empty;
        int dry = find(Items.SPONGE, 0, 9);
        if (dry >= 0) return dry;
        for (int slot = 0; slot < 9; slot++) {
            if (isPlainBlock(stack(slot))) return slot;
        }
        return -1;
    }

    private static boolean isSpare(ItemStack stack) {
        return stack.isEmpty() || stack.isOf(Items.SPONGE);
    }

    private static boolean isPlainBlock(ItemStack stack) {
        return stack.getItem() instanceof BlockItem item && !(item.getBlock() instanceof ShulkerBoxBlock) && !stack.isOf(Items.WET_SPONGE);
    }

    private int find(Item item, int from, int to) {
        for (int slot = from; slot < to; slot++) {
            if (stack(slot).isOf(item) || item == Items.AIR && stack(slot).isEmpty()) return slot;
        }
        return -1;
    }

    private ItemStack stack(int slot) {
        return mc.player.getInventory().getStack(slot);
    }

    private void stopWithoutHoe() {
        finish("No hoe with more than " + minDurability.get() + " durability left.");
    }

    /** The work is over: pick up what was dried, then turn off. */
    private void finish(String reason) {
        if (dried == 0) {
            stop(reason);
            return;
        }
        finished = reason;
        collectSince = tick;
        collectCenter = spot == null ? mc.player.getPos() : Vec3d.ofCenter(spot.pos());
        LOG.info("Work is over: " + reason + " Collecting the last sponges | " + inventory());
    }

    private void collect() {
        if (!mc.player.isAlive()) {
            stop(finished);
            return;
        }
        List<ItemEntity> drops = world.getEntitiesByClass(ItemEntity.class, Box.of(collectCenter, 1, 1, 1).expand(COLLECT_RADIUS),
            drop -> drop.isAlive() && drop.getStack().isOf(Items.SPONGE));
        long elapsed = tick - collectSince;
        if (elapsed < COLLECT_WAIT) return;

        String problem = null;
        if (!drops.isEmpty()) {
            boolean room = false;
            for (int slot = 0; slot < 36 && !room; slot++) {
                ItemStack stack = stack(slot);
                room = stack.isEmpty() || stack.isOf(Items.SPONGE) && stack.getCount() < stack.getMaxCount();
            }
            if (!room) problem = "the inventory is full";
            else if (!collectLeftovers.get()) problem = "collect-leftovers is off";
            else if (PathManagers.get() instanceof NopPathManager) problem = "Baritone is not installed";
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
            walking = true;
            BlockPos pos = BlockPos.ofFloored(target.getPos().add(0, 0.2, 0));
            LOG.info("Walking to " + target.getStack().getCount() + " sponges at " + pos.toShortString());
            // A goal with Y stops next to the block, where the drop can be just out of pickup range
            PathManagers.get().moveTo(pos, Math.abs(target.getY() - mc.player.getY()) < 1.5);
        } else if (tick - collectTargetSince >= COLLECT_ITEM_LIMIT) {
            LOG.warn("Couldn't pick up the sponges at " + target.getBlockPos().toShortString());
            unreachable.add(target.getId());
            stopWalking();
        }
    }

    /** Keeps to the same drop until it is picked up or given up. */
    private ItemEntity nextDrop(List<ItemEntity> drops) {
        if (collectTarget != null && drops.contains(collectTarget) && !unreachable.contains(collectTarget.getId())) return collectTarget;
        return drops.stream()
            .filter(drop -> !unreachable.contains(drop.getId()) && !world.getFluidState(drop.getBlockPos()).isIn(FluidTags.LAVA))
            .min(Comparator.comparingDouble(drop -> drop.squaredDistanceTo(mc.player))).orElse(null);
    }

    private void endCollecting(List<ItemEntity> drops, String problem) {
        int lying = drops.stream().mapToInt(drop -> drop.getStack().getCount()).sum();
        int collected = count(Items.SPONGE) - dryAtStart;
        LOG.info("Collected %d of %d dried, %d missing, %d still lying nearby%s".formatted(
            collected, dried, Math.max(0, dried - collected), lying, lying > 0 ? ": " + problem : ""));
        if (lying > 0) warning("%d dry sponges are left on the ground: %s.", lying, problem);
        stop(finished);
    }

    private void stopWalking() {
        if (!walking) return;
        walking = false;
        PathManagers.get().stop();
    }

    private int count(Item item) {
        int count = 0;
        for (int slot = 0; slot < 36; slot++) if (stack(slot).isOf(item)) count += stack(slot).getCount();
        return count;
    }

    private void stop(String reason) {
        LOG.info("Stopping: " + reason);
        info(reason);
        toggle();
    }

    // The spot

    private static boolean isSponge(BlockState state) {
        return state.isOf(Blocks.SPONGE) || state.isOf(Blocks.WET_SPONGE);
    }

    private double reach() {
        return Math.min(range.get(), mc.player.getBlockInteractionRange());
    }

    private void dropSpot() {
        if (spot != null && isSponge(world.getBlockState(spot.pos()))) {
            LOG.warn("A sponge is left behind at " + spot.pos().toShortString());
        }
        spot = null;
        aim = null;
        watched = null;
        mining = false;
        nextSearch = Math.max(nextSearch, tick + 1);
    }

    private boolean keepSpot() {
        BlockState state = world.getBlockState(spot.pos());
        return (state.isAir() || isSponge(state)) && mc.player.getEyePos().distanceTo(Vec3d.ofCenter(spot.pos())) <= reach() + 1;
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
            if (score >= bestScore) continue;

            BlockPos pos = mutable.toImmutable();
            for (Direction side : new Direction[]{Direction.UP, Direction.NORTH, Direction.SOUTH, Direction.WEST, Direction.EAST, Direction.DOWN}) {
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
        if (badSpots.containsKey(pos) || !world.isInBuildLimit(pos) || !world.getWorldBorder().contains(pos)
            || !world.getBlockState(pos).isAir()
            || !world.canPlace(Blocks.WET_SPONGE.getDefaultState(), pos, ShapeContext.absent())) return false;
        for (Direction side : Direction.values()) {
            if (world.getFluidState(pos.offset(side)).isIn(FluidTags.LAVA)) return false; // would burn the drop
        }
        return true;
    }

    private Aim aim(Spot spot) {
        return isSponge(world.getBlockState(spot.pos())) ? aimAtSponge(spot) : aimAtSupport(spot);
    }

    /** A look at the support's face. The sponge then appears on the same line, so it can be broken without turning. */
    private Aim aimAtSupport(Spot spot) {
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

    private static boolean hitsSupport(BlockHitResult hit, Spot spot) {
        return hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(spot.support()) && hit.getSide() == spot.side();
    }

    private Aim aimAtSponge(Spot spot) {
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

    private Aim lookAt(Vec3d point) {
        return new Aim(mc.player.getEyePos(), (float) Rotations.getYaw(point), (float) Rotations.getPitch(point));
    }

    private BlockHitResult trace(Aim aim) {
        Vec3d eye = mc.player.getEyePos();
        Vec3d end = eye.add(Vec3d.fromPolar(aim.pitch(), aim.yaw()).multiply(reach()));
        return world.raycast(new RaycastContext(eye, end, RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.NONE, mc.player));
    }

    // Logging

    private String tuning() {
        return "range=%.1f place=%dt break=%dt switch=%dt inventory=%dt wait-for-server=%s timeout=%dt auto-slowdown=%s".formatted(
            range.get(), placeDelay.get(), breakDelay.get(), switchDelay.get(), inventoryDelay.get(), waitForServer.get(), timeout.get(), autoSlowdown.get());
    }

    private String inventory() {
        if (mc.player == null) return "no player";
        int wet = 0, dry = 0, free = 0;
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = stack(slot);
            if (stack.isEmpty()) free++;
            else if (stack.isOf(Items.WET_SPONGE)) wet += stack.getCount();
            else if (stack.isOf(Items.SPONGE)) dry += stack.getCount();
        }
        return "wet " + wet + " dry " + dry + " free slots " + free;
    }

    /** Kept for the log of a failure or a kick. */
    private void remember(String action) {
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
        int ticks, pausedTicks, serverTicks, delayTicks, miningTicks;
        int dried, failures, setbacks, swaps;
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
            return dried > 0 || failures > 0 || setbacks > 0 || serverTicks > 0 || miningTicks > 0;
        }

        String summary(String title) {
            double seconds = Math.max(0.001, seconds());
            int wholeSeconds = Math.max(1, ticks / 20);
            return String.format(Locale.ROOT,
                "%s %.0fs | dried %d (%.2f/s) | failures %d setbacks %d | packets/s avg %d max %d | answer avg/max ms: place %s break %s | "
                    + "ticks %d: server %d delays %d mining %d paused %d | inventory moves %d | extra +%dt | dried in all %d, %s",
                title, seconds, dried, dried / seconds, failures, setbacks, packetsTotal / wholeSeconds, packetsMax,
                place, breaking, ticks, serverTicks, delayTicks, miningTicks, pausedTicks, swaps, slowdown, SpongeDryer.this.dried, inventory());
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
