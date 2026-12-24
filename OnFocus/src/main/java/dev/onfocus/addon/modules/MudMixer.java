package dev.onfocus.addon.modules;

import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.ItemListSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.utils.player.Rotations;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.component.type.PotionContentsComponent;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.potion.Potions;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

import java.util.List;

/**
 * Turns dirt into mud: fills a bottle from a water source, places dirt, wets it with the bottle, breaks
 * the mud and starts over. The cycle itself is {@link PlaceBreakModule}'s.
 * <p>
 * One bottle is enough. With several, the full ones are used up first. The bottle is always filled
 * before the dirt is placed, so the dirt never hides the water.
 */
public class MudMixer extends PlaceBreakModule {
    private static final double[] WATER_SIDES = {0.5, 0.2, 0.8};
    private static final double[] WATER_HEIGHTS = {0.8, 0.4};
    private static final int WATER_SEARCH_INTERVAL = 10;

    private final Setting<List<Item>> dirt = general.add(new ItemListSetting.Builder()
        .name("dirt").description("Which dirt to use. Empty means every kind that turns into mud.")
        .defaultValue(List.of(Items.DIRT)).filter(MudMixer::isDirtItem).build());
    private final Setting<Integer> bottleDelay = timing.add(new IntSetting.Builder()
        .name("bottle-delay").description("Minimum ticks from the previous step to filling the bottle or wetting the dirt.")
        .defaultValue(1).range(0, 40).sliderRange(0, 20).build());

    private Aim waterAim;
    private long nextWaterSearch;

    public MudMixer() {
        super("mud-mixer", "Turns dirt into mud: fills a bottle from water next to you, wets the placed dirt with it and breaks the mud.",
            new Names("mud-mixer", "MudMixer", "dirt", "dirt", "shovel", "mud", "made"));
    }

    @Override
    protected void reset() {
        super.reset();
        waterAim = null;
        nextWaterSearch = 0;
    }

    // What is placed and broken

    @Override
    protected boolean isPlaceItem(ItemStack stack) {
        return isDirtItem(stack.getItem()) && (dirt.get().isEmpty() || dirt.get().contains(stack.getItem()));
    }

    @Override
    protected Item productOf(Item placeItem) {
        return Items.MUD;
    }

    @Override
    protected boolean isProduct(ItemStack stack) {
        return stack.isOf(Items.MUD);
    }

    @Override
    protected boolean isTool(ItemStack stack) {
        return stack.isIn(ItemTags.SHOVELS);
    }

    /** Mud drops by hand too, only slower. */
    @Override
    protected boolean toolRequired() {
        return false;
    }

    @Override
    protected BlockState toolTarget() {
        return Blocks.MUD.getDefaultState();
    }

    @Override
    protected BlockState placeState() {
        return Blocks.DIRT.getDefaultState();
    }

    @Override
    protected boolean isDone(BlockState state) {
        return state.isOf(Blocks.MUD);
    }

    @Override
    protected boolean isRaw(BlockState state) {
        return state.isOf(Blocks.DIRT) || state.isOf(Blocks.COARSE_DIRT) || state.isOf(Blocks.ROOTED_DIRT);
    }

    @Override
    protected String rawReason() {
        return "the dirt stayed dry";
    }

    private static boolean isDirtItem(Item item) {
        return item == Items.DIRT || item == Items.COARSE_DIRT || item == Items.ROOTED_DIRT;
    }

    // Spots

    /** A bottle does nothing on the bottom side, the only one seen of a block above the eyes. */
    @Override
    protected boolean spotAllowed(BlockPos pos, BlockState state) {
        return mc.player.getEyeY() >= pos.getY();
    }

    /** Next to water the freed spot gets flooded and the drop is carried away. */
    @Override
    protected double spotPenalty(BlockPos pos, BlockState state) {
        for (Direction side : Direction.values()) {
            if (world.getFluidState(pos.offset(side)).isIn(FluidTags.WATER)) return 5;
        }
        return 0;
    }

    @Override
    protected void noSpot() {
        idle("No free spot for dirt within reach. Stand on solid ground with a free block next to you.");
    }

    @Override
    protected String extraTuning() {
        return " bottle=%dt".formatted(bottleDelay.get());
    }

    // The bottle

    private static boolean isWaterBottle(ItemStack stack) {
        if (!stack.isOf(Items.POTION)) return false;
        PotionContentsComponent contents = stack.get(DataComponentTypes.POTION_CONTENTS);
        return contents != null && contents.matches(Potions.WATER);
    }

    @Override
    protected boolean changesByHand() {
        return true;
    }

    @Override
    protected int changeDelay() {
        return bottleDelay.get();
    }

    @Override
    protected boolean takeChanger() {
        int slot = find(MudMixer::isWaterBottle, 0, 9);
        return slot >= 0 && select(slot, "water bottle");
    }

    /** An empty bottle may go to the inventory to make room for a full one. */
    @Override
    protected boolean isSpareItem(ItemStack stack) {
        return stack.isOf(Items.GLASS_BOTTLE);
    }

    @Override
    protected boolean useWorked() {
        return find(MudMixer::isWaterBottle, 0, 36) >= 0;
    }

    /** Gets a full bottle into the hotbar, filling one if there is none. */
    @Override
    protected boolean prepare() {
        if (find(MudMixer::isWaterBottle, 0, 9) >= 0) return false;
        int stored = find(MudMixer::isWaterBottle, 9, 36);
        if (stored >= 0) {
            moveToHotbar(stored, "water bottle");
            return true;
        }

        int slot = find(stack -> stack.isOf(Items.GLASS_BOTTLE) && stack.getCount() == 1, 0, 36);
        if (slot < 0) {
            slot = find(stack -> stack.isOf(Items.GLASS_BOTTLE), 0, 36);
            if (slot < 0) {
                if (tick >= nextAction) finish("No bottle left, made " + made + ".");
                return true;
            }
            // One filled out of a stack needs a slot of its own, or it is thrown on the ground
            if (find(ItemStack::isEmpty, 0, 36) < 0) {
                idle("Free an inventory slot: a bottle filled from a stack of bottles needs one.");
                return true;
            }
        }

        if (waterAim == null || !waterAim.eye().equals(mc.player.getEyePos()) || !hitsWater(waterAim)) {
            if (tick < nextWaterSearch) return true;
            waterAim = findWater();
            if (waterAim == null) {
                nextWaterSearch = tick + WATER_SEARCH_INTERVAL;
                idle("No water source within reach. Stand so that you can see one: flowing water doesn't fill a bottle.");
                return true;
            }
        }
        if (slot >= 9) {
            moveToHotbar(slot, "bottle");
            return true;
        }
        if (!select(slot, "bottle")) return true;

        Aim look = waterAim;
        Rotations.rotate(look.yaw(), look.pitch(), 0, false, () -> {
            if (!isActive() || !canUseItem() || !mc.player.getMainHandStack().isOf(Items.GLASS_BOTTLE)) return;
            if (!ready(bottleDelay.get()) || !hitsWater(look)) return;
            useItem("filling the bottle");
        });
        return true;
    }

    /** A look at the closest water source. */
    private Aim findWater() {
        Vec3d eye = mc.player.getEyePos();
        double reach = reach();
        Aim best = null;
        double bestDistance = Double.MAX_VALUE;
        for (BlockPos pos : BlockPos.iterate(BlockPos.ofFloored(eye.add(-reach, -reach, -reach)), BlockPos.ofFloored(eye.add(reach, reach, reach)))) {
            if (!world.getFluidState(pos).isIn(FluidTags.WATER) || !world.getFluidState(pos).isStill()) continue;
            double distance = eye.squaredDistanceTo(Vec3d.ofCenter(pos));
            if (distance >= bestDistance) continue;
            Aim look = aimAtWater(pos);
            if (look == null) continue;
            best = look;
            bestDistance = distance;
        }
        return best;
    }

    private Aim aimAtWater(BlockPos pos) {
        for (double y : WATER_HEIGHTS) {
            for (double x : WATER_SIDES) {
                for (double z : WATER_SIDES) {
                    Aim look = lookAt(Vec3d.of(pos).add(x, y, z));
                    if (hitsWater(look)) return look;
                }
            }
        }
        return null;
    }

    /** The same ray the game casts for a bottle. */
    private boolean hitsWater(Aim look) {
        BlockHitResult hit = trace(look, RaycastContext.FluidHandling.SOURCE_ONLY);
        return hit.getType() == HitResult.Type.BLOCK && world.getFluidState(hit.getBlockPos()).isIn(FluidTags.WATER);
    }
}
