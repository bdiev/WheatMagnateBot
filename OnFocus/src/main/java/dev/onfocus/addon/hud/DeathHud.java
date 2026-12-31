package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import net.minecraft.util.math.Vec3d;

import java.util.ArrayList;
import java.util.List;

/** The way back to the items after a death. */
public class DeathHud extends CardHud {
    public static final HudElementInfo<DeathHud> INFO = new HudElementInfo<>(GROUP, "death", "Where you died last: the place, the way there and how long your items last.", DeathHud::new);

    private final Setting<Integer> minutes = sgGeneral.add(new IntSetting.Builder()
        .name("minutes").description("How long after the death the card stays.")
        .defaultValue(30).range(1, 240).sliderRange(1, 240).build());

    public DeathHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        HudData.Death death = HudData.death();
        if (death == null) return List.of();
        long ago = (System.currentTimeMillis() - death.millis()) / 1000;
        if (ago > minutes.get() * 60L) return List.of();
        List<Row> rows = new ArrayList<>();
        boolean here = death.dimension().equals(mc.world.getRegistryKey());
        String place = Math.round(death.pos().x) + ", " + Math.round(death.pos().y) + ", " + Math.round(death.pos().z);
        rows.add(new Row(null, place, here ? blocks(flatDistance(death.pos())) : death.dimension().getValue().getPath().replace('_', ' '), null, -1, here ? death.pos() : null));
        // Five minutes, and the clock stands still while nobody is near
        long left = 300 - ago;
        rows.add(Row.of("Items", left > 0 ? "at least " + time(left) : "may be gone", left > 120 ? null : left > 0 ? WARNING : DANGER));
        return List.of(new Card("Last death", time(ago) + " ago", rows));
    }

    @Override
    protected List<Card> sample() {
        Vec3d ahead = mc.player == null ? null : mc.player.getPos().add(-100, 0, 200);
        return List.of(new Card("Last death", "1m 05s ago", List.of(new Row(null, "1204, 64, -880", "224m", null, -1, ahead), Row.of("Items", "at least 3m 55s", null))));
    }
}
