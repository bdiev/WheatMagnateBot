package dev.onfocus.addon.mixin;

import meteordevelopment.meteorclient.systems.modules.movement.ElytraBoost;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.Screen;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Redirect;

/**
 * Meteor's Elytra Boost only boosts while no screen is open, but with anti-consume on it cancels
 * the real firework use before that check. So with the chat or the pause menu open, a firework fired
 * by Baritone's elytra flight was swallowed and gave no boost: the flight lost speed and stalled.
 * Boosting doesn't need the screen closed - the boost is a client-side firework entity - so the
 * check is dropped.
 */
@Mixin(value = ElytraBoost.class, remap = false)
public abstract class ElytraBoostMixin {
    @Redirect(
        method = "boost",
        at = @At(value = "FIELD", target = "Lnet/minecraft/client/MinecraftClient;currentScreen:Lnet/minecraft/client/gui/screen/Screen;", remap = true),
        require = 0
    )
    private Screen onfocus$boostWithScreenOpen(MinecraftClient client) {
        return null;
    }
}
