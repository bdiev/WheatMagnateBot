package dev.onfocus.addon.hud;

import dev.onfocus.addon.ui.Theme;
import meteordevelopment.meteorclient.MeteorClient;
import meteordevelopment.meteorclient.events.game.GameJoinedEvent;
import meteordevelopment.meteorclient.events.game.GameLeftEvent;
import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.utils.render.color.Color;
import meteordevelopment.meteorclient.utils.world.TickRate;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.ClientPlayerEntity;
import net.minecraft.network.packet.s2c.play.DeathMessageS2CPacket;
import net.minecraft.registry.RegistryKey;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.World;

import java.util.ArrayList;
import java.util.List;

/** What the HUD elements have to remember between frames. It is gathered whether or not an element is on screen. */
public final class HudData {
    private static final int KEPT = 100;
    private static final int TPS_COLUMNS = 40, TPS_EVERY_TICKS = 60;

    public record Death(Vec3d pos, RegistryKey<World> dimension, long millis) {}
    public record Find(String name, Vec3d pos, RegistryKey<World> dimension) {}
    public record Notice(String from, String text, Color color, long millis) {}

    private static final MinecraftClient mc = MinecraftClient.getInstance();
    private static final List<Find> FINDS = new ArrayList<>();
    private static final List<Notice> NOTICES = new ArrayList<>();
    private static final float[] TPS = new float[TPS_COLUMNS];

    private static boolean inSession;
    private static long joined;
    private static int deaths;
    private static int ticks;
    private static double distance;
    private static Death death;
    private static ClientPlayerEntity lastPlayer;
    private static Vec3d lastPos;

    private HudData() {}

    public static void init() {
        MeteorClient.EVENT_BUS.subscribe(new HudData());
    }

    /** Newest first. */
    public static synchronized List<Find> finds() {
        return List.copyOf(FINDS);
    }

    public static synchronized void found(String name, double x, double y, double z) {
        if (mc.world == null) return;
        Find find = new Find(name, new Vec3d(x, y, z), mc.world.getRegistryKey());
        FINDS.remove(find);
        add(FINDS, find);
    }

    /** Newest first. */
    public static synchronized List<Notice> notices() {
        return List.copyOf(NOTICES);
    }

    public static synchronized void noticed(String from, String text, int color) {
        add(NOTICES, new Notice(from, text, Theme.color(color), System.currentTimeMillis()));
    }

    private static <T> void add(List<T> list, T entry) {
        list.addFirst(entry);
        if (list.size() > KEPT) list.removeLast();
    }

    /** The last death on this server, or null. */
    public static Death death() {
        return death;
    }

    public static int deaths() {
        return deaths;
    }

    public static double distance() {
        return distance;
    }

    public static long sessionSeconds() {
        return joined == 0 ? 0 : (System.currentTimeMillis() - joined) / 1000;
    }

    /** Oldest first, 1 is 20 ticks a second. */
    public static float[] tps() {
        return TPS.clone();
    }

    @EventHandler
    private void onJoined(GameJoinedEvent event) {
        // A proxy joins again for every server behind it: still the same session
        if (inSession) return;
        inSession = true;
        joined = System.currentTimeMillis();
        deaths = 0;
        distance = 0;
        death = null;
        java.util.Arrays.fill(TPS, 0);
        synchronized (HudData.class) {
            FINDS.clear();
        }
    }

    @EventHandler
    private void onLeft(GameLeftEvent event) {
        inSession = false;
        lastPlayer = null;
        lastPos = null;
    }

    /** From the server's word: with immediate respawn the player is a new one before a tick sees them dead. */
    @EventHandler
    private void onPacket(PacketEvent.Receive event) {
        if (!(event.packet instanceof DeathMessageS2CPacket packet)) return;
        // In line with the packets before it, a last teleport among them, and ahead of the respawn
        mc.execute(() -> {
            if (mc.player == null || packet.playerId() != mc.player.getId()) return;
            deaths++;
            death = new Death(mc.player.getPos(), mc.player.getWorld().getRegistryKey(), System.currentTimeMillis());
        });
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        if (mc.player == null || mc.world == null) return;
        Vec3d pos = mc.player.getPos();
        if (mc.player == lastPlayer && lastPos != null) {
            double moved = pos.distanceTo(lastPos);
            if (moved < 20) distance += moved; // more is a teleport
        }
        lastPlayer = mc.player;
        lastPos = pos;

        if (++ticks % TPS_EVERY_TICKS == 0) {
            System.arraycopy(TPS, 1, TPS, 0, TPS.length - 1);
            TPS[TPS.length - 1] = TickRate.INSTANCE.getTickRate() / 20;
        }
    }
}
