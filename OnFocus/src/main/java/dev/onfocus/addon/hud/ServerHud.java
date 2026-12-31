package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import meteordevelopment.meteorclient.utils.world.TickRate;
import net.minecraft.client.network.PlayerListEntry;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** How the server keeps up. */
public class ServerHud extends CardHud {
    public static final HudElementInfo<ServerHud> INFO = new HudElementInfo<>(GROUP, "server", "The server: ticks a second over the last minutes, ping, and when it stops answering.", ServerHud::new);

    private final Setting<Boolean> graph = sgGeneral.add(new BoolSetting.Builder()
        .name("graph").description("Shows the ticks a second of the last two minutes.")
        .defaultValue(true).build());
    private final Setting<Boolean> ping = sgGeneral.add(new BoolSetting.Builder()
        .name("ping").description("Shows your ping.")
        .defaultValue(true).build());
    private final Setting<Boolean> players = sgGeneral.add(new BoolSetting.Builder()
        .name("online").description("Shows how many players are on.")
        .defaultValue(true).build());

    public ServerHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<Row> rows = new ArrayList<>();
        if (mc.getNetworkHandler() == null) return List.of();
        PlayerListEntry me = mc.getNetworkHandler().getPlayerListEntry(mc.player.getUuid());
        if (ping.get() && me != null) rows.add(Row.of("Ping", me.getLatency() + " ms", me.getLatency() > 250 ? DANGER : me.getLatency() > 120 ? WARNING : null));
        if (players.get()) rows.add(Row.of("Online", String.valueOf(mc.getNetworkHandler().getPlayerList().size()), null));
        float silent = TickRate.INSTANCE.getTimeSinceLastTick();
        String note = silent > 2 && !mc.isInSingleplayer() ? "no answer for " + time(Math.round(silent)) : null;
        return List.of(new Card("Server", String.format(Locale.ROOT, "%.1f TPS", TickRate.INSTANCE.getTickRate()), note, rows, -1, graph.get() ? HudData.tps() : null));
    }

    @Override
    protected List<Card> sample() {
        return List.of(new Card("Server", "19.8 TPS", List.of(Row.of("Ping", "74 ms", null), Row.of("Online", "112", null))));
    }
}
