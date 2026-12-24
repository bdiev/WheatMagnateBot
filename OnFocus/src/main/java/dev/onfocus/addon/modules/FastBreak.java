package dev.onfocus.addon.modules;

import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.mixin.InteractionManagerInvoker;
import meteordevelopment.meteorclient.events.entity.player.BlockBreakingCooldownEvent;
import meteordevelopment.meteorclient.events.entity.player.StartBreakingBlockEvent;
import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.events.render.Render3DEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.mixin.ClientPlayerInteractionManagerAccessor;
import meteordevelopment.meteorclient.renderer.Renderer3D;
import meteordevelopment.meteorclient.settings.BlockListSetting;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.ColorSetting;
import meteordevelopment.meteorclient.settings.DoubleSetting;
import meteordevelopment.meteorclient.settings.EnumSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.KeybindSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.player.SpeedMine;
import meteordevelopment.meteorclient.systems.modules.world.PacketMine;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.PlayerUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.render.color.Color;
import meteordevelopment.meteorclient.utils.render.color.SettingColor;
import meteordevelopment.meteorclient.utils.world.BlockUtils;
import meteordevelopment.meteorclient.utils.world.TickRate;
import meteordevelopment.orbit.EventHandler;
import meteordevelopment.orbit.EventPriority;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.client.network.SequencedPacketCreator;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.network.packet.Packet;
import net.minecraft.network.packet.c2s.play.PlayerActionC2SPacket;
import net.minecraft.network.packet.c2s.play.PlayerActionC2SPacket.Action;
import net.minecraft.network.packet.c2s.play.PlayerInteractBlockC2SPacket;
import net.minecraft.network.packet.c2s.play.PlayerInteractEntityC2SPacket;
import net.minecraft.network.packet.c2s.play.PlayerInteractItemC2SPacket;
import net.minecraft.network.packet.c2s.play.UpdateSelectedSlotC2SPacket;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.util.shape.VoxelShape;
import net.minecraft.world.RaycastContext;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/**
 * Breaks blocks faster, with the settings of RusherHack's FastBreak.
 * <p>
 * Everything rests on how the server checks mining. On START it remembers the block and the tick. On
 * STOP it multiplies the ticks passed by the speed of the tool held <i>at that moment</i> and accepts
 * the block from 70% on. Hence:
 * <ul>
 * <li>Speed: STOP is sent before the progress reaches 100%, 0.3 earlier at most;</li>
 * <li>Auto Switch: the tool is only needed around STOP, not while mining;</li>
 * <li>Double Break: a block stopped too early moves to a second slot, where the server finishes it by
 * itself at 100%, leaving the first slot free for another block;</li>
 * <li>Instant Rebreak: the start tick outlives the block, so another STOP at the same place breaks
 * whatever is there at once, until something else is started.</li>
 * </ul>
 * A STOP that comes too early isn't lost either: the block lands in the second slot and breaks at 100%.
 * <p>
 * Since 1.21 Efficiency is an attribute that the server applies a tick after the tool is in hand, so
 * the tool is taken a tick ahead.
 */
public class FastBreak extends Module {
    /** What the server asks of a STOP. */
    private static final double SERVER_THRESHOLD = 0.7;
    /** From here the block breaks on the tick after START: 2 ticks x 0.5. */
    private static final double INSTAMINE_DELTA = 0.5;
    /** Past this a block is close enough to its STOP not to be moved to the slower second slot. */
    private static final double DOUBLE_BREAK_LIMIT = 0.5;
    /** Efficiency V makes a tool about four times as fast: with this much to spare it needn't be applied yet. */
    private static final double NO_SETTLE_PROGRESS = 5;
    private static final int ANSWER_TICKS = 20;
    private static final int MAX_WAIT = 400;
    private static final int MAX_TRIES = 3;
    private static final int KEEP_TOOL_TICKS = 2;

    public enum Mode { Normal, Packet }
    public enum Priority { Newest, Oldest, Closest }
    public enum BlockFilter { All, Blacklist, Whitelist }

    public enum RenderMode {
        Static, In, Out, InOut;

        @Override
        public String toString() {
            return this == InOut ? "In Out" : name();
        }
    }

    /** A block being mined with packets. */
    private static final class Mine {
        final BlockPos pos;
        final Block block;
        Direction side;
        boolean started;
        /** Server ticks since START. */
        double ticks;
        /** Share of the way to the break, for the render. */
        double progress, lastProgress;
        /** When to stop waiting for the block to break; 0 - not waiting yet. */
        int deadline;
        /** Until when the tool is kept for the server's answer. */
        int holdUntil;
        int tries;

        Mine(BlockPos pos, Block block, Direction side) {
            this.pos = pos;
            this.block = block;
            this.side = side;
        }

        void restart() {
            started = false;
            ticks = progress = lastProgress = 0;
            deadline = holdUntil = 0;
        }
    }

    private final SettingGroup general = settings.getDefaultGroup();
    private final SettingGroup switching = settings.createGroup("Auto Switch");
    private final SettingGroup rebreaking = settings.createGroup("Rebreak");
    private final SettingGroup queueing = settings.createGroup("Queue");
    private final SettingGroup filtering = settings.createGroup("Blocks");
    private final SettingGroup rendering = settings.createGroup("Render");

    private final Setting<Mode> mode = general.add(new EnumSetting.Builder<Mode>()
        .name("mode")
        .description("Normal speeds up regular mining. Packet mines a block after a single click, without holding the button.")
        .defaultValue(Mode.Normal)
        .onChanged(value -> clearWork())
        .build());
    private final Setting<Double> speed = general.add(new DoubleSetting.Builder()
        .name("speed")
        .description("How much of the mining to skip. 0.3 is the most the server accepts: with more, blocks take the full time.")
        .defaultValue(0.3)
        .range(0, 1)
        .sliderRange(0, 1)
        .build());
    private final Setting<Integer> delay = general.add(new IntSetting.Builder()
        .name("delay")
        .description("Ticks between destroying blocks.")
        .defaultValue(0)
        .range(0, 20)
        .sliderRange(0, 10)
        .build());
    private final Setting<Boolean> instamine = general.add(new BoolSetting.Builder()
        .name("instamine")
        .description("Instantly mine some blocks that normally wouldn't be.")
        .defaultValue(true)
        .build());
    private final Setting<Boolean> tpsSync = general.add(new BoolSetting.Builder()
        .name("tps-sync")
        .description("Syncs mining to the server TPS.")
        .defaultValue(true)
        .build());
    private final Setting<Boolean> grim = general.add(new BoolSetting.Builder()
        .name("grim")
        .description("Grim bypass.")
        .defaultValue(true)
        .build());
    private final Setting<Boolean> raytrace = general.add(new BoolSetting.Builder()
        .name("raytrace")
        .description("Prevent mining through walls.")
        .defaultValue(true)
        .build());
    private final Setting<Boolean> rotate = general.add(new BoolSetting.Builder()
        .name("rotate")
        .description("Rotates to the block you are currently mining.")
        .defaultValue(true)
        .build());
    private final Setting<Boolean> pauseWhileEating = general.add(new BoolSetting.Builder()
        .name("pause-while-eating")
        .description("Doesn't mine while you are eating or drinking.")
        .defaultValue(true)
        .build());
    private final Setting<Boolean> debug = general.add(new BoolSetting.Builder()
        .name("debug")
        .description("Writes every step of the packet mining to the chat.")
        .defaultValue(false)
        .build());

    private final Setting<Boolean> autoSwitch = switching.add(new BoolSetting.Builder()
        .name("auto-switch")
        .description("Automatically switches to best tool.")
        .defaultValue(true)
        .onChanged(value -> releaseTool())
        .build());
    private final Setting<Boolean> silent = switching.add(new BoolSetting.Builder()
        .name("silent")
        .description("Switch server side only.")
        .defaultValue(true)
        .visible(autoSwitch::get)
        .onChanged(value -> releaseTool())
        .build());
    private final Setting<Boolean> multiTask = switching.add(new BoolSetting.Builder()
        .name("multi-task")
        .description("Switches even while you use an item in the offhand. An item used in the main hand is never interrupted.")
        .defaultValue(true)
        .visible(() -> autoSwitch.get() && silent.get())
        .build());
    private final Setting<Boolean> returnItem = switching.add(new BoolSetting.Builder()
        .name("return")
        .description("Returns to the previous item you were holding.")
        .defaultValue(true)
        .visible(autoSwitch::get)
        .build());
    private final Setting<Boolean> fromInventory = switching.add(new BoolSetting.Builder()
        .name("inventory")
        .description("Pull tools out of inventory.")
        .defaultValue(false)
        .visible(autoSwitch::get)
        .build());
    private final Setting<Boolean> updatedNcp = switching.add(new BoolSetting.Builder()
        .name("updated-ncp")
        .description("UpdatedNCP adjustments: holds the tool from the first tick of mining, not just at the end.")
        .defaultValue(true)
        .visible(autoSwitch::get)
        .build());

    private final Setting<Boolean> instantRebreak = rebreaking.add(new BoolSetting.Builder()
        .name("instant-rebreak")
        .description("Instantly break the last block you mined.")
        .defaultValue(false)
        .build());
    private final Setting<Boolean> autoRebreak = rebreaking.add(new BoolSetting.Builder()
        .name("auto-rebreak")
        .description("Automatically remine the last block you mined.")
        .defaultValue(false)
        .build());

    private final Setting<Boolean> queueBlocks = queueing.add(new BoolSetting.Builder()
        .name("queue")
        .description("Queue up blocks to be mined. When off, a new block replaces the current one.")
        .defaultValue(true)
        .visible(() -> mode.get() == Mode.Packet)
        .build());
    private final Setting<Priority> priority = queueing.add(new EnumSetting.Builder<Priority>()
        .name("priority")
        .description("Which queued block goes next.")
        .defaultValue(Priority.Closest)
        .visible(() -> mode.get() == Mode.Packet && queueBlocks.get())
        .build());
    private final Setting<Boolean> cancelCurrent = queueing.add(new BoolSetting.Builder()
        .name("cancel-current")
        .description("Cancel the current mining progress when you click another block. The rest of the queue stays.")
        .defaultValue(false)
        .visible(() -> mode.get() == Mode.Packet && queueBlocks.get())
        .build());
    private final Setting<Boolean> doubleBreak = queueing.add(new BoolSetting.Builder()
        .name("double-break")
        .description("Breaks multiple blocks at the same time.")
        .defaultValue(true)
        .visible(() -> mode.get() == Mode.Packet && queueBlocks.get())
        .build());

    private final Setting<BlockFilter> blocks = filtering.add(new EnumSetting.Builder<BlockFilter>()
        .name("blocks")
        .description("Which blocks to break faster. The others are mined as usual.")
        .defaultValue(BlockFilter.All)
        .build());
    private final Setting<List<Block>> whitelist = filtering.add(new BlockListSetting.Builder()
        .name("whitelist")
        .description("Only these blocks.")
        .visible(() -> blocks.get() == BlockFilter.Whitelist)
        .build());
    private final Setting<List<Block>> blacklist = filtering.add(new BlockListSetting.Builder()
        .name("blacklist")
        .description("All blocks but these.")
        .visible(() -> blocks.get() == BlockFilter.Blacklist)
        .build());

    private final Setting<Boolean> render = rendering.add(new BoolSetting.Builder()
        .name("render")
        .description("Shows the blocks being mined.")
        .defaultValue(true)
        .build());
    private final Setting<RenderMode> renderMode = rendering.add(new EnumSetting.Builder<RenderMode>()
        .name("render-mode")
        .description("How the box follows the progress: keeps its size, shrinks in, grows out, or both in turn.")
        .defaultValue(RenderMode.Static)
        .visible(render::get)
        .build());
    private final Setting<SettingColor> startColor = rendering.add(new ColorSetting.Builder()
        .name("start-color")
        .description("The color at the start of mining.")
        .defaultValue(new SettingColor(255, 0, 0, 50))
        .visible(render::get)
        .build());
    private final Setting<SettingColor> endColor = rendering.add(new ColorSetting.Builder()
        .name("end-color")
        .description("The color of a block about to break.")
        .defaultValue(new SettingColor(0, 255, 0, 50))
        .visible(render::get)
        .build());
    private final Setting<Boolean> fill = rendering.add(new BoolSetting.Builder()
        .name("fill")
        .description("Fill the box.")
        .defaultValue(true)
        .visible(render::get)
        .build());
    private final Setting<Boolean> outline = rendering.add(new BoolSetting.Builder()
        .name("outline")
        .description("Outline the box.")
        .defaultValue(true)
        .visible(render::get)
        .build());
    private final Setting<Double> outlineWidth = rendering.add(new DoubleSetting.Builder()
        .name("width")
        .description("Width of outline.")
        .defaultValue(2)
        .range(1, 10)
        .sliderRange(1, 5)
        .visible(() -> render.get() && outline.get())
        .build());
    private final Setting<Boolean> outlineStatic = rendering.add(new BoolSetting.Builder()
        .name("static-outline")
        .description("The outline keeps the full size of the block.")
        .defaultValue(false)
        .visible(() -> render.get() && outline.get())
        .build());
    private final Setting<Boolean> depthTest = rendering.add(new BoolSetting.Builder()
        .name("depth-test")
        .description("Hide hidden sides.")
        .defaultValue(false)
        .visible(render::get)
        .build());

    private ClientWorld world;
    private int tick;
    /** The packet going out is this module's own. */
    private boolean sending;

    // Mining with packets
    private final List<Mine> queue = new ArrayList<>();
    /** Stopped, the server's answer is on its way. */
    private final List<Mine> awaiting = new ArrayList<>();
    private Mine main;
    /** In the server's second slot. */
    private Mine secondary;
    private int nextStart;

    // What the server's first slot remembers
    private BlockPos serverPos;
    private Direction serverSide = Direction.UP;
    private double serverTicks;
    private boolean serverStopped;

    // Rebreaking
    private BlockPos lastBroken;
    private boolean rebreakWanted;
    private int rebreakSentAt = -1;
    private int rebreakTries;

    // Regular mining
    private boolean vanillaAllowed;
    private BlockPos vanillaPos;
    private float vanillaProgress;

    // The tool
    private int silentSlot = -1;
    private int previousSlot = -1;
    private int pulledFrom = -1, pulledTo = -1;
    private int heldSince;
    private int lastEquip;

    private Renderer3D depthRenderer;
    private final Color fillColor = new Color();
    private final Color lineColor = new Color();

    public FastBreak() {
        super(OnFocusAddon.CATEGORY, "fast-break", "Break blocks faster.");

        general.add(new KeybindSetting.Builder()
            .name("abort")
            .description("Bind to abort breaking.")
            .action(this::abortAll)
            .build());
    }

    @Override
    public void onActivate() {
        reset();
        world = mc.world;
        if (Modules.get().isActive(PacketMine.class) || Modules.get().isActive(SpeedMine.class)) {
            warning("Turn off Packet Mine and Speed Mine: they get in the way of Fast Break.");
        }
    }

    @Override
    public void onDeactivate() {
        clearWork();
        reset();
    }

    @Override
    public String getInfoString() {
        return mode.get().name();
    }

    private void reset() {
        queue.clear();
        awaiting.clear();
        main = secondary = null;
        nextStart = 0;
        tick = 0;
        serverPos = null;
        serverStopped = false;
        forgetRebreak();
        vanillaAllowed = false;
        vanillaPos = null;
        silentSlot = previousSlot = pulledFrom = pulledTo = -1;
        heldSince = lastEquip = 0;
    }

    private void abortAll() {
        if (mc.currentScreen != null) return;
        clearWork();
        if (mc.interactionManager != null) mc.interactionManager.cancelBlockBreaking();
        note("Aborted.");
    }

    /** Drops all blocks and puts the previous item back. */
    private void clearWork() {
        if (mc.player == null || mc.world == null || mc.getNetworkHandler() == null) return;
        abortMain();
        queue.clear();
        awaiting.clear();
        secondary = null;
        forgetRebreak();
        releaseTool();
    }

    private void forgetRebreak() {
        lastBroken = null;
        resetRebreakTries();
    }

    private void resetRebreakTries() {
        rebreakWanted = false;
        rebreakSentAt = -1;
        rebreakTries = 0;
    }

    // Input

    @EventHandler(priority = EventPriority.HIGH)
    private void onStartBreakingBlock(StartBreakingBlockEvent event) {
        vanillaAllowed = false;
        if (event.isCancelled() || !canWork() || otherModuleMines()) return;
        BlockPos pos = event.blockPos.toImmutable();
        BlockState state = mc.world.getBlockState(pos);
        if (!BlockUtils.canBreak(pos, state) || !isAllowed(state.getBlock())) return;

        if (isPaused() || raytrace.get() && visibleHit(pos) == null) {
            event.cancel();
            return;
        }
        if (instantRebreak.get() && canRebreak(pos)) {
            rebreakWanted = true;
            event.cancel();
            return;
        }
        if (mode.get() == Mode.Packet) {
            event.cancel();
            enqueue(pos, state.getBlock(), event.direction);
            return;
        }
        if (isKnown(pos) || tick < nextStart) {
            event.cancel();
            return;
        }

        vanillaAllowed = true;
        equip(bestSlot(state));
        double delta = delta(heldSlot(), state);
        // At 1 the game breaks it by itself, unless only the server sees the tool in hand
        boolean gameWill = delta(mc.player.getInventory().selectedSlot, state) >= 1;
        if (!gameWill && (delta >= 1 || instamine.get() && delta >= INSTAMINE_DELTA)) {
            event.cancel();
            breakAtOnce(pos, event.direction, delta, true);
            nextStart = tick + 1 + delay.get();
        }
    }

    @EventHandler
    private void onBlockBreakingCooldown(BlockBreakingCooldownEvent event) {
        if (vanillaAllowed || mc.player != null && mc.player.isCreative()) event.cooldown = delay.get();
    }

    private void enqueue(BlockPos pos, Block block, Direction side) {
        if (isKnown(pos)) return;
        Mine mine = new Mine(pos, block, side);
        if (queueBlocks.get() && !cancelCurrent.get()) {
            queue.add(mine);
            return;
        }
        abortMain();
        if (!queueBlocks.get()) queue.clear();
        main = mine;
    }

    private boolean isKnown(BlockPos pos) {
        return main != null && main.pos.equals(pos) || secondary != null && secondary.pos.equals(pos)
            || queue.stream().anyMatch(mine -> mine.pos.equals(pos)) || awaiting.stream().anyMatch(mine -> mine.pos.equals(pos));
    }

    // Tick

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.world != world) {
            reset();
            world = mc.world;
        }
        if (mc.player == null || mc.world == null) return;
        tick++;
        if (!canWork()) {
            clearWork();
            return;
        }

        double serverTick = tpsSync.get() ? tpsFactor() : 1;
        serverTicks += serverTick;
        updateMines(serverTick);
        mineNormally(serverTick);
        remineLast();

        if (!isPaused()) {
            if (main == null && tick >= nextStart) main = takeNext();
            BlockPos target = main != null ? main.pos : isRebreaking() ? serverPos : secondary != null ? secondary.pos : null;
            if (target != null) {
                if (rotate.get()) lookAt(target, this::step);
                else step();
            }
        }

        if (tick - lastEquip > KEEP_TOOL_TICKS && awaiting.stream().noneMatch(mine -> tick < mine.holdUntil)) {
            // A visible switch lasts until all the work is done, a silent one no longer than needed
            if (main == null && secondary == null && queue.isEmpty()) releaseTool();
            else restoreSilentSlot();
        }
    }

    /** Counts the ticks and looks at what has become of the blocks. */
    private void updateMines(double serverTick) {
        for (Iterator<Mine> it = awaiting.iterator(); it.hasNext(); ) {
            Mine mine = it.next();
            if (isGone(mine)) {
                it.remove();
                onBroken(mine);
            }
            else if (tick >= mine.deadline) {
                it.remove();
                retry(mine);
            }
        }

        if (secondary != null) {
            Mine mine = secondary;
            advance(mine, serverTick, 1);
            if (isGone(mine)) {
                secondary = null;
                onBroken(mine);
            }
            else if (!inReach(mine.pos)) secondary = null;
            else if (mine.deadline > 0 && tick >= mine.deadline) {
                secondary = null;
                retry(mine);
            }
        }

        if (main != null) {
            if (main.started) advance(main, serverTick, threshold());
            if (isGone(main)) {
                Mine mine = main;
                main = null;
                if (mine.started) onBroken(mine);
            }
            else if (!inReach(main.pos)) abortMain();
        }

        queue.removeIf(mine -> isGone(mine) || !inReach(mine.pos));
    }

    private void advance(Mine mine, double serverTick, double goal) {
        mine.ticks += serverTick;
        mine.lastProgress = mine.progress;
        BlockState state = mc.world.getBlockState(mine.pos);
        mine.progress = Math.min(1, delta(bestSlot(state), state) * mine.ticks / Math.max(goal, 0.01));
    }

    private void onBroken(Mine mine) {
        lastBroken = mine.pos;
        note("Broke " + mine.block.getName().getString() + " at " + mine.pos.toShortString() + ", mined for " + (int) mine.ticks + " ticks.");
    }

    private void retry(Mine mine) {
        if (++mine.tries >= MAX_TRIES) {
            if (mine.pos.equals(lastBroken)) forgetRebreak();
            note("Gave up on " + mine.block.getName().getString() + " at " + mine.pos.toShortString() + ".");
            return;
        }
        note("The server didn't break " + mine.pos.toShortString() + ", trying again.");
        mine.restart();
        queue.addFirst(mine);
    }

    private Mine takeNext() {
        Mine best = null;
        double bestDistance = Double.MAX_VALUE;
        for (Mine mine : queue) {
            if (raytrace.get() && visibleHit(mine.pos) == null) continue;
            if (priority.get() == Priority.Oldest) {
                best = mine;
                break;
            }
            // Equal distances leave the last one: the newest
            double distance = priority.get() == Priority.Newest ? 0 : mc.player.getEyePos().squaredDistanceTo(mine.pos.toCenterPos());
            if (distance <= bestDistance) {
                bestDistance = distance;
                best = mine;
            }
        }
        if (best != null) queue.remove(best);
        return best;
    }

    /** One tick of mining with packets; with rotations it runs right after the look is sent. */
    private void step() {
        if (!canWork() || isPaused()) return;

        // The server finishes the second block by itself, only the tool has to be in hand by then
        int reserved = -1;
        if (secondary != null) {
            BlockState state = mc.world.getBlockState(secondary.pos);
            int slot = bestSlot(state);
            if (delta(slot, state) * (secondary.ticks + 2) >= 1) {
                equip(slot);
                if (heldSlot() == slot) {
                    reserved = slot;
                    if (secondary.deadline == 0) secondary.deadline = tick + answerTicks();
                }
            }
        }

        if (main == null) {
            if (reserved < 0 && isRebreaking()) rebreak();
            return;
        }
        BlockState state = mc.world.getBlockState(main.pos);
        int slot = bestSlot(state);
        double delta = delta(slot, state);
        boolean toolFree = reserved < 0 || reserved == slot;

        if (!main.started) start(state, slot, delta, toolFree);
        else finish(slot, delta, toolFree);
    }

    private void start(BlockState state, int slot, double delta, boolean toolFree) {
        main.side = side(main.pos, main.side);
        // With the second slot taken, the server drops a STOP below its threshold
        boolean atOnce = delta >= 1 || instamine.get() && delta >= (secondary == null ? INSTAMINE_DELTA : SERVER_THRESHOLD);
        if (atOnce) {
            if (!toolFree || !equip(slot)) return;
            breakAtOnce(main.pos, main.side, delta, false);
            await(delta);
            return;
        }
        if (updatedNcp.get() && toolFree && !equip(slot)) return;
        send(Action.START_DESTROY_BLOCK, main.pos, main.side);
        mc.player.swingHand(Hand.MAIN_HAND);
        main.started = true;
        main.ticks = 0;
        note("Mining " + state.getBlock().getName().getString() + " at " + main.pos.toShortString() + ".");
    }

    private void finish(int slot, double delta, boolean toolFree) {
        double progress = delta * main.ticks;
        boolean ready = progress >= threshold();

        if (!ready && mode.get() == Mode.Packet && queueBlocks.get() && doubleBreak.get() && secondary == null && awaiting.isEmpty()
            && progress < DOUBLE_BREAK_LIMIT && tick >= nextStart && hasSlowBlockQueued()) {
            // Too early on purpose: this moves the block to the second slot
            send(Action.STOP_DESTROY_BLOCK, main.pos, main.side);
            secondary = main;
            main = null;
            return;
        }

        if (!toolFree) return;
        if (!ready) {
            if (progress + delta >= threshold() || updatedNcp.get()) equip(slot);
            return;
        }
        if (!equip(slot)) return;
        send(Action.STOP_DESTROY_BLOCK, main.pos, main.side);
        mc.player.swingHand(Hand.MAIN_HAND);
        await(delta);
    }

    /** Whether a block waits that is worth the second slot: instant ones don't need it. */
    private boolean hasSlowBlockQueued() {
        for (Mine mine : queue) {
            BlockState state = mc.world.getBlockState(mine.pos);
            if (delta(bestSlot(state), state) < INSTAMINE_DELTA && (!raytrace.get() || visibleHit(mine.pos) != null)) return true;
        }
        return false;
    }

    /** The main block is stopped: the next one may start while the server answers. */
    private void await(double delta) {
        // Refused as too early, the block still breaks by itself at 100%
        double rest = Math.max(0, 1 / delta - main.ticks);
        main.deadline = tick + (int) Math.min(MAX_WAIT, answerTicks() + rest);
        main.holdUntil = tick + 2 + pingTicks();
        main.lastProgress = main.progress = 1;
        awaiting.add(main);
        main = null;
        nextStart = tick + 1 + delay.get();
    }

    private void breakAtOnce(BlockPos pos, Direction side, double delta, boolean predict) {
        sendSequenced(sequence -> {
            if (predict) mc.interactionManager.breakBlock(pos);
            return new PlayerActionC2SPacket(Action.START_DESTROY_BLOCK, pos, side, sequence);
        });
        send(Action.STOP_DESTROY_BLOCK, pos, side);
        mc.player.swingHand(Hand.MAIN_HAND);
        if (predict) lastBroken = pos;
        // Broken by START alone, the block never gets into the server's slot
        if (delta >= 1) serverPos = null;
    }

    private void abortMain() {
        if (main != null && main.started) send(Action.ABORT_DESTROY_BLOCK, main.pos, main.side);
        main = null;
    }

    // Regular mining

    private void mineNormally(double serverTick) {
        if (!vanillaAllowed || !mc.interactionManager.isBreakingBlock()) {
            vanillaPos = null;
            return;
        }
        ClientPlayerInteractionManagerAccessor manager = (ClientPlayerInteractionManagerAccessor) mc.interactionManager;
        BlockPos pos = manager.getCurrentBreakingBlockPos();
        BlockState state = mc.world.getBlockState(pos);
        if (state.isAir()) {
            vanillaPos = null;
            return;
        }

        equip(bestSlot(state));
        float delta = (float) (delta(heldSlot(), state) * serverTick);
        float progress = manager.getBreakingProgress();
        // The game counts with the item it sees in hand and with 20 TPS
        if (pos.equals(vanillaPos) && progress > vanillaProgress) progress = vanillaProgress + delta;
        vanillaPos = pos;
        vanillaProgress = progress;
        manager.setCurrentBreakingProgress(delta > 0 && progress + delta >= threshold() ? 1 : progress);

        boolean looking = mc.crosshairTarget instanceof BlockHitResult hit && hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(pos);
        if (rotate.get() && !looking) lookAt(pos, null);
    }

    // Rebreaking

    /** Whether the server would break the block at once: it still counts from the START of the last one. */
    private boolean canRebreak(BlockPos pos) {
        if (!serverStopped || !pos.equals(serverPos) || isKnown(pos)) return false;
        BlockState state = mc.world.getBlockState(pos);
        return BlockUtils.canBreak(pos, state) && isAllowed(state.getBlock()) && delta(bestSlot(state), state) * serverTicks >= SERVER_THRESHOLD;
    }

    private boolean isRebreaking() {
        return instantRebreak.get() && (autoRebreak.get() || rebreakWanted) && serverPos != null && inReach(serverPos)
            && canRebreak(serverPos) && (!raytrace.get() || visibleHit(serverPos) != null);
    }

    private void remineLast() {
        if (serverPos != null && mc.world.getBlockState(serverPos).isAir()) resetRebreakTries();
        if (!autoRebreak.get() || lastBroken == null || isKnown(lastBroken) || isRebreaking()) return;
        if (main != null || !queue.isEmpty() || mc.interactionManager.isBreakingBlock() || !inReach(lastBroken)) return;
        BlockState state = mc.world.getBlockState(lastBroken);
        if (BlockUtils.canBreak(lastBroken, state) && isAllowed(state.getBlock())) queue.add(new Mine(lastBroken, state.getBlock(), Direction.UP));
    }

    private void rebreak() {
        if (rebreakSentAt >= 0 && tick - rebreakSentAt < ANSWER_TICKS / 2 + pingTicks()) return;
        if (rebreakTries >= MAX_TRIES) {
            note("Can't break " + serverPos.toShortString() + " at once, mining it anew.");
            resetRebreakTries();
            serverPos = null;
            return;
        }
        BlockState state = mc.world.getBlockState(serverPos);
        int slot = bestSlot(state);
        boolean settled = equip(slot);
        if (heldSlot() != slot || !settled && delta(slot, state) * serverTicks < NO_SETTLE_PROGRESS) return;
        lastBroken = serverPos;
        serverSide = side(serverPos, serverSide);
        send(Action.STOP_DESTROY_BLOCK, serverPos, serverSide);
        mc.player.swingHand(Hand.MAIN_HAND);
        rebreakSentAt = tick;
        rebreakTries++;
        note("Rebreaking " + serverPos.toShortString() + ".");
    }

    // Packets

    private void send(Action action, BlockPos pos, Direction side) {
        if (action == Action.ABORT_DESTROY_BLOCK) sendOwn(new PlayerActionC2SPacket(action, pos, side));
        else sendSequenced(sequence -> new PlayerActionC2SPacket(action, pos, side, sequence));
    }

    private void sendOwn(Packet<?> packet) {
        boolean before = sending;
        sending = true;
        try {
            mc.getNetworkHandler().sendPacket(packet);
        } finally {
            sending = before;
        }
    }

    private void sendSequenced(SequencedPacketCreator creator) {
        boolean before = sending;
        sending = true;
        try {
            ((InteractionManagerInvoker) mc.interactionManager).onfocus$sendSequencedPacket(mc.world, creator);
        } finally {
            sending = before;
        }
    }

    @EventHandler(priority = EventPriority.LOWEST)
    private void onSendPacket(PacketEvent.Send event) {
        if (event.isCancelled() || mc.player == null || mc.getNetworkHandler() == null) return;

        if (event.packet instanceof UpdateSelectedSlotC2SPacket) {
            if (!sending) {
                silentSlot = -1;
                heldSince = tick;
            }
            return;
        }
        // Whatever is done with the item in hand has to be done with the one the player sees
        if (event.packet instanceof PlayerInteractItemC2SPacket || event.packet instanceof PlayerInteractBlockC2SPacket
            || event.packet instanceof PlayerInteractEntityC2SPacket) {
            restoreSilentSlot();
            return;
        }
        if (!(event.packet instanceof PlayerActionC2SPacket packet)) return;

        BlockPos pos = packet.getPos();
        switch (packet.getAction()) {
            case START_DESTROY_BLOCK -> {
                // The server mines one block at a time: a START from elsewhere takes our place
                if (!sending && main != null && main.started && !main.pos.equals(pos)) main.restart();
                serverPos = pos.toImmutable();
                serverSide = packet.getDirection();
                serverTicks = 0;
                serverStopped = false;
                resetRebreakTries();
            }
            case STOP_DESTROY_BLOCK -> {
                if (pos.equals(serverPos)) serverStopped = true;
                if (!sending) lastBroken = pos.toImmutable();
                // Goes out right before the STOP: Grim drops its own count of the mining on it, and to the
                // server it's about another block. See https://github.com/GrimAnticheat/Grim/issues/1296
                if (grim.get()) send(Action.ABORT_DESTROY_BLOCK, pos.up(), packet.getDirection());
            }
            case DROP_ITEM, DROP_ALL_ITEMS, SWAP_ITEM_WITH_OFFHAND -> restoreSilentSlot();
            default -> {}
        }
    }

    // The tool

    /** The slot the server has in hand. */
    private int heldSlot() {
        return silentSlot >= 0 ? silentSlot : mc.player.getInventory().selectedSlot;
    }

    private double delta(int slot, BlockState state) {
        return BlockUtils.getBreakDelta(slot, state);
    }

    /** The fastest tool, or the held item if nothing beats it. */
    private int bestSlot(BlockState state) {
        int best = heldSlot();
        if (!autoSwitch.get()) return best;
        double bestDelta = delta(best, state);
        int size = fromInventory.get() && canClick() ? 36 : 9;
        for (int slot = 0; slot < size; slot++) {
            double delta = delta(slot, state);
            if (delta > bestDelta) {
                bestDelta = delta;
                best = slot;
            }
        }
        return best;
    }

    /** @return whether the item is in hand and the server has had a tick to apply its enchantments */
    private boolean equip(int slot) {
        lastEquip = tick;
        if (heldSlot() == slot) return heldSince < tick;
        if (mc.player.isUsingItem() && (mc.player.getActiveHand() == Hand.MAIN_HAND || !silent.get() || !multiTask.get())) return false;
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return false;

        if (slot >= 9) {
            restoreSilentSlot();
            if (pulledFrom >= 0) returnPulled(); // one tool at a time, this one comes next tick
            else {
                pulledFrom = slot;
                pulledTo = mc.player.getInventory().selectedSlot;
                swapPulled();
            }
        }
        else if (!silent.get()) {
            if (previousSlot < 0) previousSlot = mc.player.getInventory().selectedSlot;
            InvUtils.swap(slot, false);
        }
        else if (slot == mc.player.getInventory().selectedSlot) restoreSilentSlot();
        else {
            sendOwn(new UpdateSelectedSlotC2SPacket(slot));
            silentSlot = slot;
        }
        heldSince = tick;
        return false;
    }

    private void restoreSilentSlot() {
        if (silentSlot < 0) return;
        silentSlot = -1;
        heldSince = tick;
        sendOwn(new UpdateSelectedSlotC2SPacket(mc.player.getInventory().selectedSlot));
    }

    /** Puts back what the player was holding. */
    private void releaseTool() {
        if (mc.player == null || mc.getNetworkHandler() == null) return;
        restoreSilentSlot();
        if (!returnItem.get()) previousSlot = pulledFrom = pulledTo = -1;
        if (previousSlot < 0 && pulledFrom < 0) return;
        if (mc.player.isUsingItem() || pulledFrom >= 0 && !canClick() || !InventoryLock.claim(this, InventoryLock.WORK)) return; // next tick
        if (pulledFrom >= 0) returnPulled();
        if (previousSlot >= 0) {
            InvUtils.swap(previousSlot, false);
            previousSlot = -1;
            heldSince = tick;
        }
    }

    private void returnPulled() {
        swapPulled();
        pulledFrom = pulledTo = -1;
    }

    private void swapPulled() {
        InvUtils.quickSwap().fromId(pulledTo).to(pulledFrom);
        heldSince = tick;
    }

    private boolean canClick() {
        return !(mc.currentScreen instanceof HandledScreen<?>) && mc.player.currentScreenHandler == mc.player.playerScreenHandler
            && mc.player.playerScreenHandler.getCursorStack().isEmpty();
    }

    // Conditions

    private boolean canWork() {
        return mc.player != null && mc.world != null && mc.interactionManager != null && mc.player.isAlive()
            && !mc.player.isCreative() && !mc.player.isSpectator();
    }

    /** These count the ticks and answers of their own mining. */
    private boolean otherModuleMines() {
        return Modules.get().isActive(SpongeDryer.class) || Modules.get().isActive(ConcreteMixer.class)
            || Modules.get().isActive(MudMixer.class);
    }

    private boolean isPaused() {
        if (!pauseWhileEating.get()) return false;
        AutoEat eat = Modules.get().get(AutoEat.class);
        return PlayerUtils.shouldPause(false, true, true) || eat != null && eat.isActive() && eat.isBusy();
    }

    private boolean isAllowed(Block block) {
        return switch (blocks.get()) {
            case All -> true;
            case Whitelist -> whitelist.get().contains(block);
            case Blacklist -> !blacklist.get().contains(block);
        };
    }

    private boolean isGone(Mine mine) {
        BlockState state = mc.world.getBlockState(mine.pos);
        return !state.isOf(mine.block) || !BlockUtils.canBreak(mine.pos, state);
    }

    private boolean inReach(BlockPos pos) {
        return mc.player.canInteractWithBlockAt(pos, 0);
    }

    private double threshold() {
        return 1 - speed.get();
    }

    private double tpsFactor() {
        float tps = TickRate.INSTANCE.getTickRate();
        return Float.isFinite(tps) && tps > 0 ? MathHelper.clamp(tps / 20.0, 0.05, 1) : 1;
    }

    private int pingTicks() {
        return MathHelper.clamp(PlayerUtils.getPing() / 50 + 1, 1, 40);
    }

    private int answerTicks() {
        return ANSWER_TICKS + pingTicks();
    }

    // Aiming

    private void lookAt(BlockPos pos, Runnable callback) {
        BlockHitResult hit = visibleHit(pos);
        Vec3d point = hit != null ? hit.getPos() : pos.toCenterPos();
        Rotations.rotate(Rotations.getYaw(point), Rotations.getPitch(point), 0, callback);
    }

    private Direction side(BlockPos pos, Direction fallback) {
        BlockHitResult hit = visibleHit(pos);
        return hit != null ? hit.getSide() : fallback;
    }

    /** Where the block can be seen from the eyes: under the crosshair, its middle or a side; null - nowhere. */
    private BlockHitResult visibleHit(BlockPos pos) {
        VoxelShape shape = mc.world.getBlockState(pos).getOutlineShape(mc.world, pos);
        if (shape.isEmpty()) return null;
        if (mc.crosshairTarget instanceof BlockHitResult target && target.getType() == HitResult.Type.BLOCK && target.getBlockPos().equals(pos)) {
            BlockHitResult hit = hit(pos, target.getPos());
            if (hit != null) return hit;
        }
        Box box = shape.getBoundingBox().offset(pos);
        Vec3d center = box.getCenter();
        BlockHitResult hit = hit(pos, center);
        if (hit != null) return hit;
        for (Direction side : Direction.values()) {
            Vec3d offset = new Vec3d(side.getOffsetX() * box.getLengthX(), side.getOffsetY() * box.getLengthY(), side.getOffsetZ() * box.getLengthZ());
            hit = hit(pos, center.add(offset.multiply(0.49)));
            if (hit != null) return hit;
        }
        return null;
    }

    private BlockHitResult hit(BlockPos pos, Vec3d point) {
        Vec3d eye = mc.player.getEyePos();
        // A bit past the point, or a ray to the very surface may fall short of it
        BlockHitResult hit = mc.world.raycast(new RaycastContext(eye, eye.add(point.subtract(eye).multiply(1.005)),
            RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.NONE, mc.player));
        return hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(pos) ? hit : null;
    }

    // Render

    @EventHandler
    private void onRender(Render3DEvent event) {
        if (!render.get() || !canWork()) return;
        boolean depth = depthTest.get();
        Renderer3D renderer = event.renderer;
        if (depth) {
            if (depthRenderer == null) {
                depthRenderer = new Renderer3D();
                depthRenderer.lines.depthTest = true;
                depthRenderer.triangles.depthTest = true;
            }
            renderer = depthRenderer;
            renderer.begin();
        }

        for (Mine mine : queue) draw(renderer, mine.pos, 0);
        for (Mine mine : awaiting) draw(renderer, mine.pos, 1);
        if (secondary != null) draw(renderer, secondary, event.tickDelta);
        if (main != null) draw(renderer, main, event.tickDelta);
        if (vanillaPos != null) draw(renderer, vanillaPos, Math.min(1, vanillaProgress / Math.max(threshold(), 0.01)));
        if (instantRebreak.get() && serverStopped && serverPos != null && !isKnown(serverPos) && inReach(serverPos)) draw(renderer, serverPos, 1);

        if (depth) {
            renderer.end();
            renderer.render(event.matrices);
        }
    }

    private void draw(Renderer3D renderer, Mine mine, float tickDelta) {
        draw(renderer, mine.pos, MathHelper.lerp(tickDelta, mine.lastProgress, mine.progress));
    }

    private void draw(Renderer3D renderer, BlockPos pos, double progress) {
        VoxelShape shape = mc.world.getBlockState(pos).getOutlineShape(mc.world, pos);
        Box full = (shape.isEmpty() ? new Box(0, 0, 0, 1, 1, 1) : shape.getBoundingBox()).offset(pos);
        if (depthTest.get()) full = full.expand(0.002); // or it flickers with the block's own sides
        double size = switch (renderMode.get()) {
            case Static -> 1;
            case In -> 1 - progress;
            case Out -> progress;
            case InOut -> Math.abs(1 - 2 * progress);
        };
        double cut = (size - 1) / 2;
        Box box = full.expand(full.getLengthX() * cut, full.getLengthY() * cut, full.getLengthZ() * cut);

        SettingColor start = startColor.get(), end = endColor.get();
        fillColor.set(mix(start.r, end.r, progress), mix(start.g, end.g, progress), mix(start.b, end.b, progress), mix(start.a, end.a, progress));
        lineColor.set(fillColor.r, fillColor.g, fillColor.b, 255);
        if (fill.get() && size > 0) renderer.boxSides(box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ, fillColor, 0);
        if (outline.get() && (size > 0 || outlineStatic.get())) drawOutline(renderer, outlineStatic.get() ? full : box);
    }

    private static int mix(int from, int to, double progress) {
        return MathHelper.clamp((int) Math.round(MathHelper.lerp(progress, from, to)), 0, 255);
    }

    /** Meteor's lines have one width, thicker ones are made of thin bars. */
    private void drawOutline(Renderer3D renderer, Box box) {
        if (outlineWidth.get() <= 1) {
            renderer.boxLines(box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ, lineColor, 0);
            return;
        }
        double half = outlineWidth.get() * 0.003;
        double[] xs = {box.minX, box.maxX}, ys = {box.minY, box.maxY}, zs = {box.minZ, box.maxZ};
        for (double y : ys) for (double z : zs) bar(renderer, box.minX, y, z, box.maxX, y, z, half);
        for (double x : xs) for (double z : zs) bar(renderer, x, box.minY, z, x, box.maxY, z, half);
        for (double x : xs) for (double y : ys) bar(renderer, x, y, box.minZ, x, y, box.maxZ, half);
    }

    private void bar(Renderer3D renderer, double x1, double y1, double z1, double x2, double y2, double z2, double half) {
        renderer.boxSides(x1 - half, y1 - half, z1 - half, x2 + half, y2 + half, z2 + half, lineColor, 0);
    }

    private void note(String message) {
        if (debug.get()) info("%s", message);
    }
}
