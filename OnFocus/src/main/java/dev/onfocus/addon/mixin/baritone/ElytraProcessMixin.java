package dev.onfocus.addon.mixin.baritone;

import baritone.api.process.PathingCommand;
import dev.onfocus.addon.baritone.BaritoneFlight;
import dev.onfocus.addon.modules.ElytraControl;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.ClientPlayerEntity;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.Redirect;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * Baritone's elytra process while Elytra Control flies its route. The first target is Meteor's build of Baritone, the second
 * the same class in the plain baritone-api jar.
 */
@Pseudo
@Mixin(targets = {"baritone.process.ElytraProcess", "baritone.dy"}, remap = false)
public abstract class ElytraProcessMixin {
    /** A durability reset closes the elytra for a moment: that's no landing. */
    @Redirect(method = "onTick", require = 0,
        at = @At(value = "INVOKE", target = "Lnet/minecraft/client/network/ClientPlayerEntity;isGliding()Z", remap = true))
    private boolean onfocus$flying(ClientPlayerEntity player) {
        return player.isGliding() || ElytraControl.fliesForBaritone();
    }

    @Inject(method = "onTick", at = @At("HEAD"), require = 0)
    private void onfocus$takeOffHere(CallbackInfoReturnable<PathingCommand> info) {
        if (ElytraControl.takesBaritoneRoutes()) BaritoneFlight.holdAutoJump();
    }

    @Inject(method = "onTick", at = @At("RETURN"), require = 0)
    private void onfocus$takeOffHereDone(CallbackInfoReturnable<PathingCommand> info) {
        BaritoneFlight.releaseAutoJump();
    }

    @Inject(method = {"pathTo(Lnet/minecraft/class_2338;)V", "pathTo(Lnet/minecraft/util/math/BlockPos;)V"}, at = @At("HEAD"), require = 0)
    private void onfocus$routeFromHere(CallbackInfo info) {
        if (ElytraControl.takesBaritoneRoutes()) BaritoneFlight.holdAutoJump();
    }

    @Inject(method = {"pathTo(Lnet/minecraft/class_2338;)V", "pathTo(Lnet/minecraft/util/math/BlockPos;)V"}, at = @At("RETURN"), require = 0)
    private void onfocus$routeFromHereDone(CallbackInfo info) {
        BaritoneFlight.releaseAutoJump();
    }

    /** Lands early when it runs out of fireworks or elytra: no fireworks are needed here. */
    @Inject(method = "a()Z", at = @At("HEAD"), cancellable = true, require = 0)
    private void onfocus$noFireworksNeeded(CallbackInfoReturnable<Boolean> info) {
        if (!ElytraControl.takesBaritoneRoutes()) return;
        ItemStack chest = MinecraftClient.getInstance().player.getEquippedStack(EquipmentSlot.CHEST);
        info.setReturnValue(chest.isDamageable() && chest.getMaxDamage() - chest.getDamage() < BaritoneFlight.minimumDurability());
    }
}
