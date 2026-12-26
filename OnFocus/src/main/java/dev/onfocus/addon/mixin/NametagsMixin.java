package dev.onfocus.addon.mixin;

import dev.onfocus.addon.hud.HudHiding;
import dev.onfocus.addon.modules.NametagZones;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.render.Nametags;
import net.minecraft.entity.Entity;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

import java.util.List;

@Mixin(value = Nametags.class, remap = false)
public abstract class NametagsMixin {
    @Shadow
    @Final
    private List<Entity> entityList;

    /**
     * Meteor removes the game's own names above players for as long as this says it draws its own.
     * With Meteor's nametags hidden it draws none, so the game's names come back.
     */
    @Inject(method = "playerNametags", at = @At("HEAD"), cancellable = true)
    private void onfocus$leaveGameNames(CallbackInfoReturnable<Boolean> cir) {
        if (HudHiding.hidingMeteorNametags()) cir.setReturnValue(false);
    }

    /** The list is complete here and not sorted yet, so what a zone hides costs neither sorting nor drawing. */
    @Inject(method = "onTick", at = @At(value = "INVOKE", target = "Ljava/util/List;sort(Ljava/util/Comparator;)V"))
    private void onfocus$leaveOutZones(TickEvent.Post event, CallbackInfo ci) {
        NametagZones zones = Modules.get().get(NametagZones.class);
        if (zones != null) zones.removeHidden(entityList);
    }
}
