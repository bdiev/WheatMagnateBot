package dev.onfocus.addon.hud;

import dev.onfocus.addon.ui.Theme;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.DoubleSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.hud.HudElement;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import meteordevelopment.meteorclient.systems.hud.HudGroup;
import meteordevelopment.meteorclient.systems.hud.HudRenderer;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.render.color.Color;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** A card for every module at work: how far it is, and why it waits when it does. */
public class WorkHud extends HudElement {
    public static final HudGroup GROUP = new HudGroup("OnFocus");
    public static final HudElementInfo<WorkHud> INFO = new HudElementInfo<>(GROUP, "work", "What the OnFocus modules are doing: progress, speed and why they wait.", WorkHud::new);

    private static final Color ACCENT = Theme.color(Theme.ACCENT);
    private static final Color WARNING = Theme.color(Theme.WARNING);
    private static final Color TEXT = Theme.color(Theme.TEXT);
    private static final Color TEXT_DIM = Theme.color(Theme.TEXT_DIM);
    private static final Color TRACK = Theme.color(Theme.KEY);
    private static final List<Card> SAMPLE = List.of(
        new Card("Sponge Dryer", new ModuleStatus("340 / 512 · 4.1/s", 0.66, null)),
        new Card("Map Painter", new ModuleStatus("3 / 9", 0.33, "using an item")));

    private final SettingGroup sgGeneral = settings.getDefaultGroup();

    private final Setting<Double> scale = sgGeneral.add(new DoubleSetting.Builder()
        .name("scale").description("The size of the cards.")
        .defaultValue(1).min(0.5).sliderRange(0.5, 3).build());
    private final Setting<Integer> minWidth = sgGeneral.add(new IntSetting.Builder()
        .name("min-width").description("The least width of a card, so that it doesn't jump with every number.")
        .defaultValue(230).min(0).sliderRange(0, 500).build());
    private final Setting<Integer> opacity = sgGeneral.add(new IntSetting.Builder()
        .name("opacity").description("How solid the background is; 0 leaves only the text.")
        .defaultValue(210).range(0, 255).sliderRange(0, 255).build());
    private final Setting<Boolean> showBar = sgGeneral.add(new BoolSetting.Builder()
        .name("progress-bar").description("Shows a bar where the end of the work is known.")
        .defaultValue(true).build());

    private record Card(String title, ModuleStatus status) {}

    private List<Card> cards = List.of();

    public WorkHud() {
        super(INFO);
    }

    @Override
    public void tick(HudRenderer renderer) {
        List<Card> shown = new ArrayList<>();
        // The list of active modules is drawn from elsewhere too: the order here must not depend on it
        for (Module module : Modules.get().getActive()) {
            if (!(module instanceof ModuleStatus.Source source)) continue;
            ModuleStatus status = source.status();
            if (status != null) shown.add(new Card(module.title, status));
        }
        shown.sort(Comparator.comparing(Card::title));
        cards = shown.isEmpty() && isInEditor() ? SAMPLE : shown;

        double width = minWidth.get() * scale.get(), height = 0;
        for (Card card : cards) {
            double line = text(renderer, card.title()) + pad() * 2 + text(renderer, card.status().text());
            if (card.status().pause() != null) line = Math.max(line, text(renderer, card.status().pause()));
            width = Math.max(width, line + pad() * 3);
            height += height(renderer, card) + pad() / 2;
        }
        setSize(width, Math.max(1, height - pad() / 2));
    }

    @Override
    public void render(HudRenderer renderer) {
        double y = this.y;
        Color panel = Theme.color(Theme.PANEL, opacity.get()), border = Theme.color(Theme.PANEL_BORDER, opacity.get());
        for (Card card : cards) {
            ModuleStatus status = card.status();
            boolean paused = status.pause() != null;
            double height = height(renderer, card), px = Math.max(1, scale.get()), line = lineHeight(renderer);

            if (opacity.get() > 0) {
                rounded(renderer, x, y, getWidth(), height, px, border);
                rounded(renderer, x + px, y + px, getWidth() - px * 2, height - px * 2, px, panel);
            }
            renderer.quad(x + px, y + px * 2, px * 3, height - px * 4, paused ? WARNING : ACCENT);

            double left = x + pad() * 2, right = x + getWidth() - pad(), top = y + pad() * 0.75;
            renderer.text(card.title(), left, top, TEXT, true, scale.get());
            renderer.text(status.text(), right - text(renderer, status.text()), top, paused ? TEXT_DIM : ACCENT, true, scale.get());
            top += line;
            if (paused) {
                renderer.text(status.pause(), left, top, WARNING, true, scale.get());
                top += line;
            }
            if (bar(status)) {
                double full = right - left;
                renderer.quad(left, top + pad() / 4, full, px * 3, TRACK);
                renderer.quad(left, top + pad() / 4, full * status.progress(), px * 3, paused ? WARNING : ACCENT);
            }
            y += height + pad() / 2;
        }
    }

    private boolean bar(ModuleStatus status) {
        return showBar.get() && status.progress() >= 0;
    }

    private double height(HudRenderer renderer, Card card) {
        return pad() * 1.5 + lineHeight(renderer) * (card.status().pause() == null ? 1 : 2) + (bar(card.status()) ? pad() / 4 + Math.max(1, scale.get()) * 3 : 0);
    }

    private double pad() {
        return 8 * scale.get();
    }

    private double lineHeight(HudRenderer renderer) {
        return renderer.textHeight(true, scale.get());
    }

    private double text(HudRenderer renderer, String text) {
        return renderer.textWidth(text, true, scale.get());
    }

    private static void rounded(HudRenderer renderer, double x, double y, double width, double height, double corner, Color color) {
        renderer.quad(x + corner, y, width - corner * 2, corner, color);
        renderer.quad(x, y + corner, width, height - corner * 2, color);
        renderer.quad(x + corner, y + height - corner, width - corner * 2, corner, color);
    }
}
