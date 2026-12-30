package dev.onfocus.addon.modules;

import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.sponge.SpongeField;
import meteordevelopment.meteorclient.events.entity.player.SendMovementPacketsEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.renderer.ShapeMode;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.DoubleSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.render.RenderUtils;
import meteordevelopment.meteorclient.utils.render.color.Color;
import meteordevelopment.meteorclient.utils.world.BlockUtils;
import meteordevelopment.orbit.EventHandler;
import meteordevelopment.orbit.EventPriority;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.FluidDrainable;
import net.minecraft.block.ShapeContext;
import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.client.option.KeyBinding;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.entity.ItemEntity;
import net.minecraft.fluid.FluidState;
import net.minecraft.item.HoeItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.ActionResult;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Dries water out with sponges: of all the spots within reach it takes the one where a sponge removes
 * the most water for good, see {@link SpongeField}. The player only has to move along.
 * <p>
 * Once there is nothing left to dry within reach, the used sponges are broken and picked up. One that
 * still touches water stays: it holds that water back.
 * <p>
 * The client doesn't know what a sponge takes until the server says so. Till then the water it should
 * take counts as gone, so the next sponge is placed for what is left, not for the same water.
 */
public class AutoSponge extends Module {
    private static final double[] FACE_SAMPLES = {0, -0.3, 0.3};
    /** Looks tried in one search: most spots behind a wall can't be seen from any side. */
    private static final int MAX_TRACES = 600;
    private static final int SEARCH_INTERVAL = 10;
    /** Ticks a spot the server refused is left alone. */
    private static final int BAD_SPOT_TICKS = 100;
    private static final int INVENTORY_DELAY = 5;
    /** Hoes with less durability than this are left alone. */
    private static final int MIN_DURABILITY = 10;
    private static final int MAX_MINING_TICKS = 100;
    /** Ticks a broken sponge's place is left alone: the server may put the sponge back. */
    private static final int BROKEN_SPOT_TICKS = 20;
    /** Ticks and blocks from a broken sponge that its drop is looked for. */
    private static final int DROP_TICKS = 1200;
    private static final double DROP_RADIUS = 3;
    private static final double WALK_RADIUS = 8;
    private static final int WALK_LIMIT = 100;
    /** Ticks without movement keys before the module walks by itself. */
    private static final int STILL_TICKS = 20;
    private static final Color SIDE_COLOR = new Color(255, 230, 80, 30);
    private static final Color LINE_COLOR = new Color(255, 230, 80, 255);

    private final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgCollect = settings.createGroup("Collecting");

    private final Setting<Double> range = sgGeneral.add(new DoubleSetting.Builder()
        .name("range").description("How far from your eyes to place sponges. Never farther than the game allows.")
        .defaultValue(4.5).range(1, 6).sliderRange(1, 6).build());
    private final Setting<Integer> delay = sgGeneral.add(new IntSetting.Builder()
        .name("delay").description("Ticks between two sponges. In a big room fast placing helps: the water has less time to flow back.")
        .defaultValue(4).range(1, 100).sliderRange(1, 40).build());
    private final Setting<Integer> minSources = sgGeneral.add(new IntSetting.Builder()
        .name("min-sources").description("Water sources a sponge has to remove to be worth placing. Raise it to save sponges; 1 dries out every last one.")
        .defaultValue(1).range(1, 65).sliderRange(1, 65).build());
    private final Setting<Boolean> onlyLasting = sgGeneral.add(new BoolSetting.Builder()
        .name("only-lasting").description("Counts only the water that will not flow back for min-sources. Saves sponges in open water, but a big room may need sponges that don't pay off at once.")
        .defaultValue(false).build());
    private final Setting<Integer> timeout = sgGeneral.add(new IntSetting.Builder()
        .name("timeout").description("Ticks to wait for the server to show what a sponge took before looking at that water again.")
        .defaultValue(40).range(5, 200).sliderRange(10, 100).build());
    private final Setting<Boolean> refill = sgGeneral.add(new BoolSetting.Builder()
        .name("refill").description("Takes sponges from the inventory when the hotbar runs out of them.")
        .defaultValue(true).build());
    private final Setting<Boolean> collect = sgCollect.add(new BoolSetting.Builder()
        .name("collect").description("Breaks the used sponges once there is nothing left to dry within reach. A sponge that still touches water stays, or the water would flow in. A hoe in the hotbar makes it faster.")
        .defaultValue(true).build());
    private final Setting<Boolean> onlyOwn = sgCollect.add(new BoolSetting.Builder()
        .name("only-own").description("Breaks only the sponges this module placed since it was turned on, not every wet sponge within reach.")
        .defaultValue(true).visible(collect::get).build());
    private final Setting<Boolean> walk = sgCollect.add(new BoolSetting.Builder()
        .name("walk-to-drops").description("Walks to the broken sponges lying nearby when you stand still. Back, left, right or sneak stops it.")
        .defaultValue(true).visible(collect::get).build());
    private final Setting<Boolean> render = sgGeneral.add(new BoolSetting.Builder()
        .name("render").description("Briefly highlights every sponge placed.")
        .defaultValue(true).build());

    /** Sponges placed and not wet yet. */
    private final Map<BlockPos, Pending> pending = new HashMap<>();
    private final Map<BlockPos, Long> badSpots = new HashMap<>();
    /** Sponges placed by the module, and when each was last seen in its place. */
    private final Map<BlockPos, Long> own = new HashMap<>();
    /** Where sponges were broken, and until when their drops are looked for. */
    private final Map<BlockPos, Long> broken = new HashMap<>();
    private final Set<Integer> unreachable = new HashSet<>();
    private BlockPos mining;
    private int miningTicks;
    private boolean moreToPlace, walking;
    private long nextCollect, stillSince, walkSince;
    private ItemEntity walkTarget;
    private ClientWorld world;
    private SpongeField field;
    private int radius;
    private long tick, nextAction, switchedAt;
    private int lastSlot, placed;
    private String idleReason;

    public AutoSponge() {
        super(OnFocusAddon.CATEGORY, "auto-sponge", "Dries water out: places sponges within reach where they remove the most water, then collects them.");
    }

    @Override
    public void onActivate() {
        reset();
        placed = 0;
    }

    @Override
    public void onDeactivate() {
        reset();
        field = null;
    }

    private void reset() {
        world = mc.world;
        pending.clear();
        badSpots.clear();
        own.clear();
        broken.clear();
        unreachable.clear();
        mining = null;
        moreToPlace = false;
        nextCollect = tick;
        stillSince = tick;
        stopWalking();
        nextAction = tick;
        switchedAt = tick;
        lastSlot = -1;
        idleReason = null;
    }

    @Override
    public String getInfoString() {
        return Integer.toString(placed);
    }

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.world == null || mc.player == null) return;
        if (world != mc.world) reset();
        tick++;
        int slot = mc.player.getInventory().selectedSlot;
        if (slot != lastSlot) {
            lastSlot = slot;
            switchedAt = tick;
        }

        badSpots.values().removeIf(until -> until <= tick);
        pending.entrySet().removeIf(entry -> {
            BlockState state = world.getBlockState(entry.getKey());
            if (state.isOf(Blocks.WET_SPONGE)) return true;
            if (state.isOf(Blocks.SPONGE)) return tick >= entry.getValue().until();
            badSpots.put(entry.getKey(), tick + BAD_SPOT_TICKS); // the server took it back
            return true;
        });
        broken.values().removeIf(until -> until <= tick);
        own.entrySet().removeIf(entry -> {
            BlockPos pos = entry.getKey();
            // Gone for a moment may be only the client's guess, and an unloaded chunk tells nothing
            if (!world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4) || isSponge(world.getBlockState(pos))) entry.setValue(tick);
            return tick - entry.getValue() > timeout.get();
        });
    }

    /** The player has moved this tick already, so the look is aimed from where the server will see them. */
    @EventHandler(priority = EventPriority.HIGH)
    private void onMovement(SendMovementPacketsEvent.Pre event) {
        if (world == null || world != mc.world || mc.player == null) return;
        if (!canWork()) {
            mining = null;
            stopWalking();
            return;
        }
        if (mining != null) {
            mine();
            return;
        }
        if (tick >= nextAction) moreToPlace = placeNext();
        // Drying comes first, and a sponge just placed may still change what is left to dry
        if (moreToPlace || !pending.isEmpty() || !collect.get()) {
            stopWalking();
            return;
        }
        if (tick >= nextCollect) {
            nextCollect = tick + delay.get();
            mining = findUsed();
            if (mining != null) {
                miningTicks = 0;
                stopWalking();
                mine();
                return;
            }
        }
        pickUp();
    }

    /** @return whether there is a sponge to place and a place for it */
    private boolean placeNext() {
        int slot = find(Items.SPONGE, 0, 9);
        int stored = slot < 0 && refill.get() ? find(Items.SPONGE, 9, 36) : -1;
        if (slot < 0 && stored < 0) {
            idle("No dry sponges left.");
            return false;
        }

        Target target = findTarget();
        if (target == null) {
            nextAction = tick + SEARCH_INTERVAL;
            return false;
        }
        if (slot < 0) return moveToHotbar(stored);
        idleReason = null;
        if (mc.player.getInventory().selectedSlot != slot) {
            // Placed a tick later: the server has to have the sponge in hand by then
            if (InventoryLock.claim(this, InventoryLock.WORK)) InvUtils.swap(slot, false);
            return true;
        }
        if (tick > switchedAt) Rotations.rotate(target.yaw(), target.pitch(), 0, false, () -> place(target));
        return true;
    }

    private boolean canWork() {
        return mc.interactionManager != null && mc.getCameraEntity() == mc.player && mc.player.isAlive()
            && !mc.player.isSpectator() && !mc.player.hasVehicle() && !mc.player.isUsingItem()
            && mc.player.getAbilities().allowModifyWorld && !(mc.currentScreen instanceof HandledScreen)
            && !mc.options.attackKey.isPressed() && !mc.options.useKey.isPressed();
    }

    private void idle(String reason) {
        if (reason.equals(idleReason)) return;
        idleReason = reason;
        warning(reason);
    }

    // Placing

    /** Runs right after the look was sent. */
    private void place(Target target) {
        if (!isActive() || world != mc.world || !canWork() || !mc.player.getMainHandStack().isOf(Items.SPONGE)) return;
        BlockHitResult hit = trace(target.yaw(), target.pitch());
        if (!target.pos().equals(landing(hit))) return;
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return;

        ActionResult result = mc.interactionManager.interactBlock(mc.player, Hand.MAIN_HAND, hit);
        nextAction = tick + delay.get();
        if (!result.isAccepted() || !world.getBlockState(target.pos()).isOf(Blocks.SPONGE)) {
            badSpots.put(target.pos(), tick + BAD_SPOT_TICKS);
            return;
        }
        mc.player.swingHand(Hand.MAIN_HAND);
        pending.put(target.pos(), new Pending(tick + timeout.get(), target.water()));
        own.put(target.pos(), tick);
        placed++;
        if (render.get()) RenderUtils.renderTickingBlock(target.pos(), SIDE_COLOR, LINE_COLOR, ShapeMode.Both, 0, 10, true, false);
    }

    // Choosing the spot

    private double reach() {
        return Math.min(range.get(), mc.player.getBlockInteractionRange());
    }

    private Target findTarget() {
        Vec3d eye = mc.player.getEyePos();
        BlockPos center = BlockPos.ofFloored(eye);
        int near = (int) Math.ceil(reach());
        BlockPos corner = scan(center, near + SpongeField.MARGIN);

        List<Candidate> candidates = new ArrayList<>();
        for (BlockPos pos : BlockPos.iterate(center.add(-near, -near, -near), center.add(near, near, near))) {
            int index = index(corner, pos);
            if (!field.is(index, SpongeField.SOURCE) && !field.touchesWater(index)) continue;
            // The face clicked is at most this far from the center of the spot
            double distance = eye.distanceTo(Vec3d.ofCenter(pos));
            if (distance > reach() + 0.9 || !isFree(pos)) continue;

            SpongeField.Drain drain = field.drain(index);
            if ((onlyLasting.get() ? drain.lasting() : drain.sources()) < minSources.get()) continue;
            // Water gone for good comes first. In a big room every sponge may lose all of it at first,
            // then the one that takes the most is best.
            candidates.add(new Candidate(pos.toImmutable(), drain, drain.lasting() * 4 + drain.sources(), distance));
        }
        candidates.sort(Comparator.comparingInt((Candidate candidate) -> -candidate.score()).thenComparingDouble(Candidate::distance));

        int[] traces = {MAX_TRACES};
        for (Candidate candidate : candidates) {
            float[] look = aim(candidate.pos(), traces);
            if (look != null) return new Target(candidate.pos(), look[0], look[1], positions(corner, candidate.drain().cells()));
            if (traces[0] <= 0) break;
        }
        return null;
    }

    /** Reads the blocks around into the field. @return its corner */
    private BlockPos scan(BlockPos center, int radius) {
        if (field == null || this.radius != radius) {
            field = new SpongeField(radius);
            this.radius = radius;
        }
        BlockPos corner = center.add(-radius, -radius, -radius);
        BlockPos.Mutable pos = new BlockPos.Mutable();
        for (int y = 0; y < field.size; y++) {
            for (int z = 0; z < field.size; z++) {
                for (int x = 0; x < field.size; x++) {
                    pos.set(corner.getX() + x, corner.getY() + y, corner.getZ() + z);
                    field.set(field.index(x, y, z), flags(world.getBlockState(pos)));
                }
            }
        }
        for (Pending sponge : pending.values()) {
            for (BlockPos water : sponge.water()) {
                int x = water.getX() - corner.getX(), y = water.getY() - corner.getY(), z = water.getZ() - corner.getZ();
                if (x < 0 || y < 0 || z < 0 || x >= field.size || y >= field.size || z >= field.size) continue;
                int index = field.index(x, y, z);
                if (field.is(index, SpongeField.WATER)) field.set(index, 0);
            }
        }
        return corner;
    }

    @SuppressWarnings("deprecation") // isSolid is what the game itself asks here
    private static int flags(BlockState state) {
        int flags = state.isSolid() ? SpongeField.SOLID : 0;
        FluidState fluid = state.getFluidState();
        if (fluid.isIn(FluidTags.WATER)) {
            if (fluid.isStill()) flags |= SpongeField.SOURCE;
            if (state.getBlock() instanceof FluidDrainable || state.isOf(Blocks.KELP) || state.isOf(Blocks.KELP_PLANT)
                || state.isOf(Blocks.SEAGRASS) || state.isOf(Blocks.TALL_SEAGRASS)) flags |= SpongeField.WATER;
        }
        return flags;
    }

    private int index(BlockPos corner, BlockPos pos) {
        return field.index(pos.getX() - corner.getX(), pos.getY() - corner.getY(), pos.getZ() - corner.getZ());
    }

    private List<BlockPos> positions(BlockPos corner, int[] cells) {
        List<BlockPos> positions = new ArrayList<>(cells.length);
        int size = field.size;
        for (int cell : cells) positions.add(corner.add(cell % size, cell / (size * size), cell / size % size));
        return positions;
    }

    private boolean isFree(BlockPos pos) {
        if (badSpots.containsKey(pos) || !world.isInBuildLimit(pos) || !world.getWorldBorder().contains(pos)) return false;
        BlockState state = world.getBlockState(pos);
        return state.isReplaceable() && !state.getFluidState().isIn(FluidTags.LAVA)
            && world.canPlace(Blocks.SPONGE.getDefaultState(), pos, ShapeContext.absent());
    }

    // Aiming

    /** A look that places a block at the spot, or null if there is nothing in sight to place it against. */
    private float[] aim(BlockPos pos, int[] traces) {
        Vec3d eye = mc.player.getEyePos();
        // Seagrass and the like is clicked itself
        if (!world.getBlockState(pos).getOutlineShape(world, pos).isEmpty()) {
            float[] look = lookIfLands(Vec3d.ofCenter(pos), pos, traces);
            if (look != null) return look;
        }
        for (Direction side : Direction.values()) {
            BlockPos support = pos.offset(side);
            BlockState base = world.getBlockState(support);
            if (base.isReplaceable() || BlockUtils.isClickable(base.getBlock()) || base.getOutlineShape(world, support).isEmpty()) continue;
            Vec3d out = Vec3d.of(side.getVector());
            Vec3d face = Vec3d.ofCenter(pos).add(out.multiply(0.5));
            if (eye.subtract(face).dotProduct(out) >= 0) continue; // seen from behind
            for (double u : FACE_SAMPLES) {
                for (double v : FACE_SAMPLES) {
                    Vec3d shift = switch (side.getAxis()) {
                        case X -> new Vec3d(0, u, v);
                        case Y -> new Vec3d(u, 0, v);
                        case Z -> new Vec3d(u, v, 0);
                    };
                    float[] look = lookIfLands(face.add(shift), pos, traces);
                    if (look != null) return look;
                    if (traces[0] <= 0) return null;
                }
            }
        }
        return null;
    }

    private float[] lookIfLands(Vec3d point, BlockPos pos, int[] traces) {
        traces[0]--;
        float yaw = (float) Rotations.getYaw(point), pitch = (float) Rotations.getPitch(point);
        return pos.equals(landing(trace(yaw, pitch))) ? new float[]{yaw, pitch} : null;
    }

    private BlockHitResult trace(float yaw, float pitch) {
        Vec3d eye = mc.player.getEyePos();
        Vec3d end = eye.add(Vec3d.fromPolar(pitch, yaw).multiply(reach()));
        return world.raycast(new RaycastContext(eye, end, RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.NONE, mc.player));
    }

    /** Where a block clicked on there would go, or null if the click would do something else. */
    private BlockPos landing(BlockHitResult hit) {
        if (hit.getType() != HitResult.Type.BLOCK) return null;
        BlockState state = world.getBlockState(hit.getBlockPos());
        if (BlockUtils.isClickable(state.getBlock())) return null;
        return state.isReplaceable() ? hit.getBlockPos() : hit.getBlockPos().offset(hit.getSide());
    }

    // Collecting

    private static boolean isSponge(BlockState state) {
        return state.isOf(Blocks.WET_SPONGE) || state.isOf(Blocks.SPONGE);
    }

    /** A wet sponge, or an own one that stayed dry, that holds no water back. */
    private boolean isUsed(BlockPos pos) {
        BlockState state = world.getBlockState(pos);
        if (!isSponge(state) || badSpots.containsKey(pos) || pending.containsKey(pos)) return false;
        if (!own.containsKey(pos) && (onlyOwn.get() || !state.isOf(Blocks.WET_SPONGE))) return false;
        for (Direction side : Direction.values()) {
            // Water doesn't flow up
            if (side != Direction.DOWN && world.getFluidState(pos.offset(side)).isIn(FluidTags.WATER)) return false;
        }
        return true;
    }

    private BlockPos findUsed() {
        Vec3d eye = mc.player.getEyePos();
        BlockPos center = BlockPos.ofFloored(eye);
        int near = (int) Math.ceil(reach());
        List<BlockPos> used = new ArrayList<>();
        for (BlockPos pos : BlockPos.iterate(center.add(-near, -near, -near), center.add(near, near, near))) {
            if (isUsed(pos)) used.add(pos.toImmutable());
        }
        used.sort(Comparator.comparingDouble(pos -> eye.squaredDistanceTo(Vec3d.ofCenter(pos))));
        for (BlockPos pos : used) if (aimAtSponge(pos) != null) return pos;
        return null;
    }

    private float[] aimAtSponge(BlockPos pos) {
        for (double x : FACE_SAMPLES) {
            for (double y : FACE_SAMPLES) {
                for (double z : FACE_SAMPLES) {
                    Vec3d point = Vec3d.ofCenter(pos).add(x, y, z);
                    float yaw = (float) Rotations.getYaw(point), pitch = (float) Rotations.getPitch(point);
                    if (hits(yaw, pitch, pos)) return new float[]{yaw, pitch};
                }
            }
        }
        return null;
    }

    private boolean hits(float yaw, float pitch, BlockPos pos) {
        BlockHitResult hit = trace(yaw, pitch);
        return hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(pos);
    }

    private void mine() {
        BlockPos pos = mining;
        if (!isSponge(world.getBlockState(pos))) {
            broken.put(pos, tick + DROP_TICKS);
            badSpots.put(pos, tick + BROKEN_SPOT_TICKS);
            nextCollect = tick + delay.get();
            mining = null;
            return;
        }
        if (++miningTicks > MAX_MINING_TICKS) {
            badSpots.put(pos, tick + BAD_SPOT_TICKS);
            mining = null;
            return;
        }
        float[] look = isUsed(pos) ? aimAtSponge(pos) : null;
        if (look == null) {
            mining = null;
            return;
        }
        int slot = toolSlot();
        if (mc.player.getInventory().selectedSlot != slot) {
            if (InventoryLock.claim(this, InventoryLock.WORK)) InvUtils.swap(slot, false);
            return;
        }
        if (tick <= switchedAt) return;
        Rotations.rotate(look[0], look[1], 0, false, () -> {
            if (isActive() && world == mc.world && pos.equals(mining) && canWork() && hits(look[0], look[1], pos)) BlockUtils.breakBlock(pos, true);
        });
    }

    /** The fastest hoe of the hotbar; without one, a slot whose item doesn't wear out. */
    private int toolSlot() {
        BlockState sponge = Blocks.WET_SPONGE.getDefaultState();
        int best = -1;
        double bestSpeed = 0;
        for (int slot = 0; slot < 9; slot++) {
            ItemStack stack = mc.player.getInventory().getStack(slot);
            if (!(stack.getItem() instanceof HoeItem) || stack.isDamageable() && stack.getMaxDamage() - stack.getDamage() <= MIN_DURABILITY) continue;
            double speed = BlockUtils.getBreakDelta(slot, sponge);
            if (speed <= bestSpeed) continue;
            bestSpeed = speed;
            best = slot;
        }
        if (best >= 0) return best;
        int selected = mc.player.getInventory().selectedSlot;
        if (!mc.player.getMainHandStack().isDamageable()) return selected;
        for (int slot = 0; slot < 9; slot++) if (!mc.player.getInventory().getStack(slot).isDamageable()) return slot;
        return selected;
    }

    /** Walks to the closest drop of a sponge broken here, unless the player is moving. */
    private void pickUp() {
        boolean keys = mc.options.backKey.isPressed() || mc.options.leftKey.isPressed() || mc.options.rightKey.isPressed() || mc.options.sneakKey.isPressed();
        // While walking these two are held by the module itself
        if (!walking) keys |= mc.options.forwardKey.isPressed() || mc.options.jumpKey.isPressed();
        if (keys) stillSince = tick;
        if (!walk.get() || mc.currentScreen != null || tick - stillSince < STILL_TICKS || broken.isEmpty()) {
            stopWalking();
            return;
        }

        ItemEntity drop = nextDrop();
        if (drop == null) {
            stopWalking();
            return;
        }
        if (drop != walkTarget) {
            walkTarget = drop;
            walkSince = tick;
        }
        if (tick - walkSince >= WALK_LIMIT || !walkTo(drop)) {
            unreachable.add(drop.getId());
            stopWalking();
        }
    }

    /** Keeps to the same drop until it is picked up or given up. */
    private ItemEntity nextDrop() {
        List<ItemEntity> drops = world.getEntitiesByClass(ItemEntity.class, mc.player.getBoundingBox().expand(WALK_RADIUS, 2, WALK_RADIUS), drop ->
            drop.isAlive() && (drop.getStack().isOf(Items.WET_SPONGE) || drop.getStack().isOf(Items.SPONGE))
                && !unreachable.contains(drop.getId()) && hasRoom(drop.getStack())
                && broken.keySet().stream().anyMatch(pos -> Vec3d.ofCenter(pos).isInRange(drop.getPos(), DROP_RADIUS)));
        if (walkTarget != null && drops.contains(walkTarget)) return walkTarget;
        return drops.stream().min(Comparator.comparingDouble(drop -> drop.squaredDistanceTo(mc.player))).orElse(null);
    }

    private boolean hasRoom(ItemStack drop) {
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = mc.player.getInventory().getStack(slot);
            if (stack.isEmpty() || ItemStack.areItemsAndComponentsEqual(stack, drop) && stack.getCount() < stack.getMaxCount()) return true;
        }
        return false;
    }

    /** Straight to the drop with the movement keys. @return false in front of lava or a deep fall */
    private boolean walkTo(ItemEntity drop) {
        Vec3d feet = mc.player.getPos();
        if (drop.getPos().subtract(feet).horizontalLength() < 0.3) {
            releaseKeys(); // the target stays, so its time still runs out
            return true;
        }
        float yaw = (float) Rotations.getYaw(drop.getPos());
        if (dangerous(BlockPos.ofFloored(feet.add(Vec3d.fromPolar(0, yaw).multiply(0.8))))) return false;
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

    private void stopWalking() {
        walkTarget = null;
        releaseKeys();
    }

    private void releaseKeys() {
        if (!walking) return;
        walking = false;
        // Back to what the keyboard really holds
        KeyBinding.updatePressedStates();
    }

    // Items

    private int find(Item item, int from, int to) {
        for (int slot = from; slot < to; slot++) {
            if (mc.player.getInventory().getStack(slot).isOf(item)) return slot;
        }
        return -1;
    }

    /** @return whether a sponge is on its way to the hotbar */
    private boolean moveToHotbar(int from) {
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler || !mc.player.playerScreenHandler.getCursorStack().isEmpty()) return true;
        int to = -1;
        for (int slot = 0; slot < 9 && to < 0; slot++) if (mc.player.getInventory().getStack(slot).isEmpty()) to = slot;
        if (to < 0) to = find(Items.WET_SPONGE, 0, 9);
        if (to < 0) {
            idle("Free a hotbar slot for the sponges.");
            nextAction = tick + SEARCH_INTERVAL;
            return false;
        }
        if (!InventoryLock.claim(this, InventoryLock.WORK)) return true;
        InvUtils.quickSwap().fromId(to).to(from);
        nextAction = tick + INVENTORY_DELAY;
        return true;
    }

    /** @param water what the sponge should take, counted as gone meanwhile */
    private record Pending(long until, List<BlockPos> water) {}

    private record Candidate(BlockPos pos, SpongeField.Drain drain, int score, double distance) {}

    private record Target(BlockPos pos, float yaw, float pitch, List<BlockPos> water) {}
}
