package dev.onfocus.addon.mixin;

import com.llamalad7.mixinextras.injector.wrapoperation.Operation;
import com.llamalad7.mixinextras.injector.wrapoperation.WrapOperation;
import dev.onfocus.addon.modules.AreaExplorer;
import meteordevelopment.meteorclient.events.game.OpenScreenEvent;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.objectweb.asm.Opcodes;

@Mixin(value = Modules.class, remap = false)
public abstract class MeteorModulesMixin {
    @WrapOperation(method = "onOpenScreen", at = @At(value = "FIELD", opcode = Opcodes.GETFIELD,
        target = "Lmeteordevelopment/meteorclient/systems/modules/Module;toggleOnBindRelease:Z"))
    private boolean onfocus$releaseBindOnScreen(Module module, Operation<Boolean> original, OpenScreenEvent event) {
        return original.call(module) && !(module instanceof AreaExplorer explorer && explorer.keepRunningOnScreen(event.screen));
    }
}
