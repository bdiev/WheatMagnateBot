package dev.onfocus.addon.modules;

import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.ItemListSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.world.BlockUtils;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.ConcretePowderBlock;
import net.minecraft.item.BlockItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.Hand;
import net.minecraft.util.Identifier;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;

import java.util.List;

/**
 * Turns concrete powder into concrete: places the powder where it touches water, so the server puts
 * concrete there at once, breaks it with a pickaxe and starts over. The cycle itself is
 * {@link PlaceBreakModule}'s.
 * <p>
 * Powder hardens when water is on a side of it or above it, or when it is placed into flowing
 * water; water below doesn't count. Water sources are never used as spots, so the water stays. With
 * no water within reach, a water bucket is poured next to the player.
 */
public class ConcreteMixer extends PlaceBreakModule {
    private static final Direction[] HORIZONTAL = {Direction.NORTH, Direction.SOUTH, Direction.WEST, Direction.EAST};
    /** Ticks for poured water to spread before spots are looked for. */
    private static final int WATER_SETTLE = 40;
    private static final int POUR_RETRY = 100;

    private final Setting<List<Item>> colors = general.add(new ItemListSetting.Builder()
        .name("colors").description("Which concrete powder to use. Empty means every colour.")
        .defaultValue(List.of()).filter(ConcreteMixer::isPowderItem).build());
    private final Setting<Boolean> pourWater = general.add(new BoolSetting.Builder()
        .name("pour-water").description("With no water within reach, pours a water bucket next to you. A 1-deep hole keeps the water from spreading and pushing the drops away.")
        .defaultValue(true).build());

    private long nextPour;

    public ConcreteMixer() {
        super("concrete-mixer", "Turns concrete powder into concrete: places it next to water and breaks it with a pickaxe.",
            new Names("concrete-mixer", "ConcreteMixer", "powder", "concrete powder", "pickaxe", "concrete", "made"));
    }

    @Override
    protected void reset() {
        super.reset();
        nextPour = 0;
    }

    // What is placed and broken

    @Override
    protected boolean isPlaceItem(ItemStack stack) {
        return isPowderItem(stack.getItem()) && (colors.get().isEmpty() || colors.get().contains(stack.getItem()));
    }

    @Override
    protected Item productOf(Item placeItem) {
        String path = Registries.ITEM.getId(placeItem).getPath().replace("_concrete_powder", "_concrete");
        return Registries.ITEM.get(Identifier.ofVanilla(path));
    }

    @Override
    protected boolean isProduct(ItemStack stack) {
        return stack.getItem() instanceof BlockItem item && isConcrete(item.getBlock());
    }

    @Override
    protected boolean isTool(ItemStack stack) {
        return stack.isIn(ItemTags.PICKAXES);
    }

    @Override
    protected BlockState toolTarget() {
        return Blocks.WHITE_CONCRETE.getDefaultState();
    }

    @Override
    protected BlockState placeState() {
        return Blocks.WHITE_CONCRETE_POWDER.getDefaultState();
    }

    @Override
    protected boolean isDone(BlockState state) {
        return isConcrete(state.getBlock());
    }

    @Override
    protected boolean isRaw(BlockState state) {
        return state.getBlock() instanceof ConcretePowderBlock;
    }

    @Override
    protected String rawReason() {
        return "the powder didn't harden, no water touches it";
    }

    @Override
    protected boolean rawIsFinal() {
        return true;
    }

    private static boolean isPowderItem(Item item) {
        return item instanceof BlockItem block && block.getBlock() instanceof ConcretePowderBlock;
    }

    private static boolean isConcrete(Block block) {
        return Registries.BLOCK.getId(block).getPath().endsWith("_concrete");
    }

    // Spots

    /** Air, or flowing water: the powder replaces it and hardens. A source would be used up, so it never counts. */
    @Override
    protected boolean isEmpty(BlockState state) {
        return state.isAir() || state.isOf(Blocks.WATER) && !state.getFluidState().isStill();
    }

    /** Whether powder placed here turns into concrete at once, as the game decides it. */
    @Override
    protected boolean spotAllowed(BlockPos pos, BlockState state) {
        if (state.getFluidState().isIn(FluidTags.WATER)) return true;
        for (Direction side : Direction.values()) {
            if (side == Direction.DOWN) continue; // water below doesn't count
            BlockPos near = pos.offset(side);
            BlockState neighbour = world.getBlockState(near);
            if (neighbour.getFluidState().isIn(FluidTags.WATER) && !neighbour.isSideSolidFullSquare(world, near, side.getOpposite())) return true;
        }
        return false;
    }

    /** In flowing water the drop is carried away. */
    @Override
    protected double spotPenalty(BlockPos pos, BlockState state) {
        return state.isAir() ? 0 : 3;
    }

    @Override
    protected String extraTuning() {
        return " pour-water=%s colors=%d".formatted(pourWater.get(), colors.get().size());
    }

    // Water

    /** No spot was found: pours water if there is none within reach. */
    @Override
    protected void noSpot() {
        if (!pourWater.get()) {
            idle("No spot touching water within reach. Stand by water: the powder hardens with water on its side or above it.");
            return;
        }
        if (waterNearby()) {
            idle("No free spot touching water within reach. The powder needs water on its side or above it, not below.");
            return;
        }
        if (tick < nextPour || tick < nextAction) return;

        int slot = find(stack -> stack.isOf(Items.WATER_BUCKET), 0, 9);
        if (slot < 0) {
            int stored = find(stack -> stack.isOf(Items.WATER_BUCKET), 9, 36);
            if (stored >= 0) moveToHotbar(stored, "water bucket");
            else idle("No water within reach and no water bucket.");
            return;
        }
        Spot target = findWaterSpot();
        if (target == null) {
            idle("No place to pour water within reach. Stand on solid ground with a free block next to you.");
            return;
        }
        if (!select(slot, "water bucket") || tick < switchedAt + switchDelay.get()) return;
        Aim look = aimAtSupport(target);
        if (look == null) return;

        Rotations.rotate(look.yaw(), look.pitch(), 0, false, () -> {
            if (!isActive() || spot != null || !canWork() || !mc.player.getMainHandStack().isOf(Items.WATER_BUCKET)) return;
            if (!hitsSupport(trace(look), target)) return;
            mc.interactionManager.interactItem(mc.player, Hand.MAIN_HAND);
            nextPour = tick + POUR_RETRY;
            nextSearch = tick + WATER_SETTLE;
            idleReason = null;
            remember("poured water at " + target.pos().toShortString());
            log.info("Poured water at " + target.pos().toShortString() + ", waiting for it to spread");
        });
    }

    private boolean waterNearby() {
        double reach = reach() + 1;
        Vec3d eye = mc.player.getEyePos();
        for (BlockPos pos : BlockPos.iterate(BlockPos.ofFloored(eye.add(-reach, -reach, -reach)), BlockPos.ofFloored(eye.add(reach, reach, reach)))) {
            if (world.getFluidState(pos).isIn(FluidTags.WATER)) return true;
        }
        return false;
    }

    /** Where to pour: on solid ground a bit away from the player, best in a hole that keeps the water in. */
    private Spot findWaterSpot() {
        Vec3d eye = mc.player.getEyePos();
        Vec3d feet = mc.player.getPos();
        Vec3d look = Vec3d.fromPolar(0, mc.player.getYaw());
        double reach = reach();
        Box player = mc.player.getBoundingBox();
        Spot best = null;
        double bestScore = Double.MAX_VALUE;

        for (BlockPos mutable : BlockPos.iterate(BlockPos.ofFloored(eye.add(-reach, -reach, -reach)), BlockPos.ofFloored(eye.add(reach, reach, reach)))) {
            if (badSpots.containsKey(mutable) || !world.getBlockState(mutable).isAir() || player.intersects(new Box(mutable))) continue;
            BlockPos below = mutable.down();
            BlockState floor = world.getBlockState(below);
            if (!floor.isSideSolidFullSquare(world, below, Direction.UP) || BlockUtils.isClickable(floor.getBlock())) continue;
            Vec3d offset = Vec3d.ofBottomCenter(mutable).subtract(feet);
            double flat = offset.horizontalLength();
            if (flat < 1.5 || Math.abs(offset.y) > 1.5) continue;
            double score = Math.abs(flat - 2) - 0.3 * offset.multiply(1, 0, 1).normalize().dotProduct(look);
            for (Direction side : HORIZONTAL) {
                BlockPos near = mutable.offset(side);
                if (world.getBlockState(near).isSideSolidFullSquare(world, near, side.getOpposite())) score -= 2;
            }
            if (score >= bestScore) continue;
            Spot candidate = new Spot(mutable.toImmutable(), below.toImmutable(), Direction.UP);
            if (aimAtSupport(candidate) == null) continue;
            best = candidate;
            bestScore = score;
        }
        return best;
    }
}
