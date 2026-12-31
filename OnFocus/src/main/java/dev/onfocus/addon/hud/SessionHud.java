package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;

import java.util.ArrayList;
import java.util.List;

/** Numbers of the time since joining. */
public class SessionHud extends CardHud {
    public static final HudElementInfo<SessionHud> INFO = new HudElementInfo<>(GROUP, "session", "This time on the server: how long, how far you got, deaths, and when night falls.", SessionHud::new);

    private final Setting<Boolean> distance = sgGeneral.add(new BoolSetting.Builder()
        .name("distance").description("Shows the way made.")
        .defaultValue(true).build());
    private final Setting<Boolean> deaths = sgGeneral.add(new BoolSetting.Builder()
        .name("deaths").description("Shows how many times you died.")
        .defaultValue(true).build());
    private final Setting<Boolean> daytime = sgGeneral.add(new BoolSetting.Builder()
        .name("night").description("Shows how long until night or morning, in the Overworld.")
        .defaultValue(true).build());

    public SessionHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<Row> rows = new ArrayList<>();
        if (distance.get()) rows.add(Row.of("Distance", blocks(HudData.distance()), null));
        if (deaths.get()) rows.add(Row.of("Deaths", String.valueOf(HudData.deaths()), HudData.deaths() > 0 ? WARNING : null));
        if (daytime.get() && mc.world.getDimension().hasSkyLight() && !mc.world.getDimension().hasFixedTime()) {
            long time = mc.world.getTimeOfDay() % 24000;
            // When monsters start to spawn under a clear sky, and when they stop
            boolean day = time < 13188 || time >= 23031;
            long until = day ? (13188 - time + 24000) % 24000 : 23031 - time;
            rows.add(Row.of(day ? "Night in" : "Morning in", time(until / 20), day && until > 1200 ? null : WARNING));
        }
        return List.of(new Card("Session", time(HudData.sessionSeconds()), rows));
    }

    @Override
    protected List<Card> sample() {
        return List.of(new Card("Session", "2h 14m", List.of(Row.of("Distance", "48.2km", null), Row.of("Deaths", "0", null), Row.of("Night in", "4m 12s", null))));
    }
}
