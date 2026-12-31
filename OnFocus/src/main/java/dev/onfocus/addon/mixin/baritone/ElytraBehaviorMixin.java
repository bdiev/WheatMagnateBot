package dev.onfocus.addon.mixin.baritone;

import dev.onfocus.addon.modules.ElytraControl;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import net.minecraft.util.math.Vec3d;

/** What Baritone does to fly its route itself, off while Elytra Control flies it. Targets as in {@link ElytraProcessMixin}. */
@Pseudo
@Mixin(targets = {"baritone.process.elytra.ElytraBehavior", "baritone.em"}, remap = false)
public abstract class ElytraBehaviorMixin {
    @Inject(method = {
        "a(Lnet/minecraft/class_243;Lnet/minecraft/class_243;ZZ)V",
        "a(Lnet/minecraft/util/math/Vec3d;Lnet/minecraft/util/math/Vec3d;ZZ)V"
    }, at = @At("HEAD"), cancellable = true, require = 0)
    private void onfocus$noFireworks(CallbackInfo info) {
        if (ElytraControl.takesBaritoneRoutes()) info.cancel();
    }

    /**
     * Working out the pitch to glide at. Its native raytracer ends the whole game when a ray starts where it ends, and unlike a
     * glide we do come to stand exactly on a point of the route.
     */
    @Inject(method = {
        "a(Lbaritone/em$g;)Lbaritone/em$f;",
        "a(Lbaritone/process/elytra/ElytraBehavior$SolverContext;)Lbaritone/process/elytra/ElytraBehavior$Solution;"
    }, at = @At("HEAD"), cancellable = true, require = 0)
    private void onfocus$noPitch(CallbackInfoReturnable<Object> info) {
        if (ElytraControl.takesBaritoneRoutes()) info.setReturnValue(null);
    }

    /** The same raytracer on the points in sight: Baritone checks for equal ends only, not for nearly equal ones. */
    @Inject(method = {
        "a(Lnet/minecraft/class_243;Lnet/minecraft/class_243;Z)Z",
        "a(Lnet/minecraft/util/math/Vec3d;Lnet/minecraft/util/math/Vec3d;Z)Z"
    }, at = @At("HEAD"), cancellable = true, require = 0)
    private void onfocus$noEmptyRays(Vec3d start, Vec3d end, boolean ignoreLava, CallbackInfoReturnable<Boolean> info) {
        if (start.squaredDistanceTo(end) < 1.0E-4) info.setReturnValue(true);
    }
}
