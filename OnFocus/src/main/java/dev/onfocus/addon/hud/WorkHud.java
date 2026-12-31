package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** A card for every module at work: how far it is, and why it waits when it does. */
public class WorkHud extends CardHud {
    public static final HudElementInfo<WorkHud> INFO = new HudElementInfo<>(GROUP, "work", "What the OnFocus modules are doing: progress, speed and why they wait.", WorkHud::new);

    private final Setting<Boolean> showBar = sgGeneral.add(new BoolSetting.Builder()
        .name("progress-bar").description("Shows a bar where the end of the work is known.")
        .defaultValue(true).build());
    private final Setting<Boolean> timeLeft = sgGeneral.add(new BoolSetting.Builder()
        .name("time-left").description("Adds how long the rest will take, from the speed so far.")
        .defaultValue(true).build());
    private final Setting<Boolean> onlyPaused = sgGeneral.add(new BoolSetting.Builder()
        .name("only-waiting").description("Shows a module only while it waits for something.")
        .defaultValue(false).build());

    /** Where a module's progress was measured from. */
    private record Start(long millis, double progress) {}

    private final Map<String, Start> starts = new HashMap<>();

    public WorkHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<Card> shown = new ArrayList<>();
        for (Module module : Modules.get().getActive()) {
            if (!(module instanceof ModuleStatus.Source source)) continue;
            ModuleStatus status = source.status();
            if (status == null || onlyPaused.get() && status.pause() == null) continue;
            shown.add(card(module.title, status));
        }
        // The list of active modules has no order of its own
        shown.sort(Comparator.comparing(Card::title));
        return shown;
    }

    private Card card(String title, ModuleStatus status) {
        String left = timeLeft.get() ? left(title, status) : "";
        return new Card(title, status.text() + left, status.pause(), List.of(), showBar.get() ? status.progress() : -1, null);
    }

    private String left(String title, ModuleStatus status) {
        double progress = status.progress();
        Start start = starts.get(title);
        long now = System.currentTimeMillis();
        // Time spent waiting says nothing about the speed
        if (progress < 0 || status.pause() != null || start == null || progress < start.progress()) {
            starts.put(title, new Start(now, progress));
            return "";
        }
        double done = progress - start.progress();
        // Some modules tell their own time
        if (now - start.millis() < 10_000 || done < 0.005 || progress >= 1 || status.text().contains("~")) return "";
        return " · ~" + time(Math.round((now - start.millis()) / 1000.0 * (1 - progress) / done));
    }

    @Override
    protected List<Card> sample() {
        return List.of(card("Sponge Dryer", new ModuleStatus("340 / 512 · 4.1/s", 0.66, null)), card("Map Painter", new ModuleStatus("3 / 9", 0.33, "using an item")));
    }
}
