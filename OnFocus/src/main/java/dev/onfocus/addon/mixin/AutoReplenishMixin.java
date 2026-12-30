package dev.onfocus.addon.mixin;

import meteordevelopment.meteorclient.systems.modules.player.AutoReplenish;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.Constant;
import org.spongepowered.asm.mixin.injection.ModifyConstant;

/**
 * Keeps Meteor's Auto Replenish off the armor you wear. Putting armor on by right click empties its hotbar
 * slot, and the module looks for the same item to refill it - from the inventory's end, worn armor included,
 * so it finds the very piece just put on. Meteor also counts the armor slots the wrong way round, so what it
 * then takes off is another piece: the elytra for leggings, the leggings for an elytra.
 */
@Mixin(value = AutoReplenish.class, remap = false)
public class AutoReplenishMixin {
    /** The search starts at the inventory's size (41) minus this: 6 makes it the last slot of the main inventory, 35. */
    @ModifyConstant(method = "findItem", constant = @Constant(intValue = 2), require = 0)
    private int onfocus$skipWornArmor(int fromEnd) {
        return 6;
    }
}
