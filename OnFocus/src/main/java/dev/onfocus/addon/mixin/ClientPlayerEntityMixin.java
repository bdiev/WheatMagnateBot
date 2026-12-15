package dev.onfocus.addon.mixin;

import dev.onfocus.addon.modules.AreaExplorer;
import meteordevelopment.meteorclient.systems.modules.Modules;
import net.minecraft.client.network.ClientPlayerEntity;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(ClientPlayerEntity.class)
public class ClientPlayerEntityMixin {
    @Inject(method = "updateHealth", at = @At("HEAD"))
    private void onfocus$observeScanDamage(float health, CallbackInfo ci) {
        Modules modules = Modules.get();
        AreaExplorer explorer = modules == null ? null : modules.get(AreaExplorer.class);
        if (explorer != null && explorer.isActive()) explorer.observeDamage((ClientPlayerEntity) (Object) this, health);
    }

    @Inject(method = "updateHealth", at = @At("RETURN"))
    private void onfocus$observeScanDeath(float health, CallbackInfo ci) {
        Modules modules = Modules.get();
        AreaExplorer explorer = modules == null ? null : modules.get(AreaExplorer.class);
        if (explorer != null && explorer.isActive()) explorer.observeDeath();
    }
}
