package dev.onfocus.addon.mixin;

import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.ui.ModuleWindow;
import meteordevelopment.meteorclient.gui.GuiTheme;
import meteordevelopment.meteorclient.gui.WidgetScreen;
import meteordevelopment.meteorclient.systems.modules.Module;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/** The addon's modules open in a window of its own; everybody else's stay with Meteor's. */
@Mixin(value = GuiTheme.class, remap = false)
public abstract class GuiThemeMixin {
    @Inject(method = "moduleScreen", at = @At("HEAD"), cancellable = true, require = 0)
    private void onfocus$ownWindow(Module module, CallbackInfoReturnable<WidgetScreen> info) {
        if (module.addon instanceof OnFocusAddon) info.setReturnValue(new ModuleWindow((GuiTheme) (Object) this, module));
    }
}
