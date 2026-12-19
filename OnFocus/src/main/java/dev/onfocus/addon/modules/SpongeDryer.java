package dev.onfocus.addon.modules;

import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.item.HoeItem;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;

/**
 * Dries wet sponges in the Nether: places one next to the player, where it dries at once, breaks it
 * with a hoe and starts over. The cycle itself is {@link PlaceBreakModule}'s.
 */
public class SpongeDryer extends PlaceBreakModule {
    public SpongeDryer() {
        super("sponge-dryer", "Dries wet sponges in the Nether: places them one by one and breaks them with a hoe.",
            new Names("sponge-dryer", "SpongeDryer", "sponge", "wet sponges", "hoe", "dry sponges", "dried"));
    }

    @Override
    protected boolean isPlaceItem(ItemStack stack) {
        return stack.isOf(Items.WET_SPONGE);
    }

    @Override
    protected Item productOf(Item placeItem) {
        return Items.SPONGE;
    }

    @Override
    protected boolean isProduct(ItemStack stack) {
        return stack.isOf(Items.SPONGE);
    }

    @Override
    protected boolean isTool(ItemStack stack) {
        return stack.getItem() instanceof HoeItem;
    }

    @Override
    protected BlockState toolTarget() {
        return Blocks.SPONGE.getDefaultState();
    }

    @Override
    protected BlockState placeState() {
        return Blocks.WET_SPONGE.getDefaultState();
    }

    @Override
    protected boolean isDone(BlockState state) {
        return state.isOf(Blocks.SPONGE);
    }

    @Override
    protected boolean isRaw(BlockState state) {
        return state.isOf(Blocks.WET_SPONGE);
    }

    @Override
    protected String rawReason() {
        return "the sponge stayed wet";
    }

    @Override
    protected String notReady() {
        return world.getDimension().ultrawarm() ? null : "Sponges dry only in the Nether, waiting for it.";
    }

    @Override
    protected void noSpot() {
        idle("No free spot for a sponge within reach. Stand on solid ground with a free block next to you.");
    }
}
