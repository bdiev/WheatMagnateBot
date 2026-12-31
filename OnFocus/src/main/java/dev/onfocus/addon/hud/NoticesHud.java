package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;

import java.util.ArrayList;
import java.util.List;

/** Notices stay readable after their pop-up is gone. */
public class NoticesHud extends CardHud {
    public static final HudElementInfo<NoticesHud> INFO = new HudElementInfo<>(GROUP, "notices", "The last important notices, for when a pop-up was missed.", NoticesHud::new);

    private final Setting<Integer> most = sgGeneral.add(new IntSetting.Builder()
        .name("most").description("The most notices to list.")
        .defaultValue(4).range(1, 20).sliderRange(1, 20).build());
    private final Setting<Integer> minutes = sgGeneral.add(new IntSetting.Builder()
        .name("minutes").description("How long a notice stays.")
        .defaultValue(15).range(1, 240).sliderRange(1, 240).build());

    public NoticesHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<Row> rows = new ArrayList<>();
        for (HudData.Notice notice : HudData.notices()) {
            long ago = (System.currentTimeMillis() - notice.millis()) / 1000;
            if (rows.size() >= most.get() || ago > minutes.get() * 60L) break;
            String text = notice.from() + ": " + notice.text();
            rows.add(Row.of(text.length() > 60 ? text.substring(0, 59) + "…" : text, ago < 60 ? "now" : ago / 60 + "m", notice.color()));
        }
        return rows.isEmpty() ? List.of() : List.of(new Card("Notices", "", rows));
    }

    @Override
    protected List<Card> sample() {
        return List.of(new Card("Notices", "", List.of(Row.of("Map Painter: all 9 maps are drawn", "now", accent()), Row.of("Auto Totem+: 1 totem left", "12m", DANGER))));
    }
}
