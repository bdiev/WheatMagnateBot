package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import net.minecraft.util.math.Vec3d;

import java.util.ArrayList;
import java.util.List;

/** What Area Explorer came across lately. */
public class FindsHud extends CardHud {
    public static final HudElementInfo<FindsHud> INFO = new HudElementInfo<>(GROUP, "finds", "The last finds of Area Explorer: what, how far and which way.", FindsHud::new);

    private final Setting<Integer> most = sgGeneral.add(new IntSetting.Builder()
        .name("most").description("The most finds to list.")
        .defaultValue(5).range(1, 20).sliderRange(1, 20).build());

    public FindsHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<Row> rows = new ArrayList<>();
        int total = 0;
        for (HudData.Find find : HudData.finds()) {
            if (!find.dimension().equals(mc.world.getRegistryKey())) continue;
            total++;
            if (rows.size() < most.get()) rows.add(new Row(null, find.name(), blocks(flatDistance(find.pos())), null, -1, find.pos()));
        }
        return rows.isEmpty() ? List.of() : List.of(new Card("Finds", String.valueOf(total), rows));
    }

    @Override
    protected List<Card> sample() {
        Vec3d ahead = mc.player == null ? null : mc.player.getPos().add(300, 0, -200);
        return List.of(new Card("Finds", "12", List.of(new Row(null, "Base #47", "360m", null, -1, ahead), new Row(null, "Elytra", "1.2km", null, -1, ahead))));
    }
}
