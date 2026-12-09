package dev.onfocus.addon.mixin;

import dev.onfocus.addon.modules.BotHandoff;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;
import net.minecraft.client.network.CookieStorage;
import net.minecraft.client.network.ServerAddress;
import net.minecraft.client.network.ServerInfo;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Holds a connection with a bot's profile until the site has taken that bot off the server (Bot Handoff). */
@Mixin(ConnectScreen.class)
public abstract class ConnectScreenMixin {
    @Inject(
        method = "connect(Lnet/minecraft/client/gui/screen/Screen;Lnet/minecraft/client/MinecraftClient;Lnet/minecraft/client/network/ServerAddress;Lnet/minecraft/client/network/ServerInfo;ZLnet/minecraft/client/network/CookieStorage;)V",
        at = @At("HEAD"),
        cancellable = true
    )
    private static void onfocus$holdForBot(Screen parent, MinecraftClient client, ServerAddress address, ServerInfo info, boolean quickPlay, CookieStorage cookies, CallbackInfo ci) {
        if (BotHandoff.holdConnection(parent, address, info, quickPlay, cookies)) ci.cancel();
    }
}
