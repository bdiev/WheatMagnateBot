package dev.onfocus.addon.mixin;

import net.minecraft.client.network.ClientPlayerInteractionManager;
import net.minecraft.client.network.SequencedPacketCreator;
import net.minecraft.client.world.ClientWorld;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Invoker;

@Mixin(ClientPlayerInteractionManager.class)
public interface InteractionManagerInvoker {
    @Invoker("sendSequencedPacket")
    void onfocus$sendSequencedPacket(ClientWorld world, SequencedPacketCreator creator);
}
