package dev.onfocus.addon.hud;

import dev.onfocus.addon.ui.Theme;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.ColorSetting;
import meteordevelopment.meteorclient.settings.DoubleSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.hud.HudElement;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import meteordevelopment.meteorclient.systems.hud.HudGroup;
import meteordevelopment.meteorclient.systems.hud.HudRenderer;
import meteordevelopment.meteorclient.utils.render.color.Color;
import meteordevelopment.meteorclient.utils.render.color.SettingColor;
import net.minecraft.client.MinecraftClient;
import net.minecraft.item.ItemStack;
import net.minecraft.util.math.Vec3d;

import java.util.List;

/** What every OnFocus HUD element is made of: cards in the addon's colours. An element only says what is on them. */
public abstract class CardHud extends HudElement {
    public static final HudGroup GROUP = new HudGroup("OnFocus");

    protected static final Color WARNING = Theme.color(Theme.WARNING);
    protected static final Color DANGER = Theme.color(Theme.DANGER);
    protected static final Color TEXT = Theme.color(Theme.TEXT);
    protected static final Color DIM = Theme.color(Theme.TEXT_DIM);
    private static final Color TRACK = Theme.color(Theme.KEY);

    protected final MinecraftClient mc = MinecraftClient.getInstance();
    protected final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgLook = settings.createGroup("Look");

    private final Setting<Double> scale = sgLook.add(new DoubleSetting.Builder()
        .name("scale").description("The size of the cards.")
        .defaultValue(1).min(0.5).sliderRange(0.5, 3).build());
    private final Setting<Integer> minWidth = sgLook.add(new IntSetting.Builder()
        .name("min-width").description("The least width of a card, so that it doesn't jump with every number.")
        .defaultValue(230).min(0).sliderRange(0, 500).build());
    private final Setting<Integer> opacity = sgLook.add(new IntSetting.Builder()
        .name("opacity").description("How solid the background is; 0 leaves only the text.")
        .defaultValue(210).range(0, 255).sliderRange(0, 255).build());
    private final Setting<Boolean> showTitle = sgLook.add(new BoolSetting.Builder()
        .name("title").description("Shows the first line with the name.")
        .defaultValue(true).build());
    private final Setting<Boolean> shadow = sgLook.add(new BoolSetting.Builder()
        .name("text-shadow").description("Draws a shadow under the text.")
        .defaultValue(true).build());
    private final Setting<Boolean> ownColor = sgLook.add(new BoolSetting.Builder()
        .name("own-color").description("Uses a colour of your choice in place of the addon's green.")
        .defaultValue(false).build());
    private final Setting<SettingColor> color = sgLook.add(new ColorSetting.Builder()
        .name("color").description("The colour of the stripe, the bars and the numbers.")
        .defaultValue(new SettingColor(63, 224, 184)).visible(ownColor::get).build());

    /**
     * @param value    right of the title, or empty
     * @param note     a line under the title in the warning colour, or null
     * @param progress 0 to 1 for a bar at the bottom, or below 0
     * @param graph    0 to 1 for each column, or null
     */
    protected record Card(String title, String value, String note, List<Row> rows, double progress, float[] graph) {
        Card(String title, String value, List<Row> rows) {
            this(title, value, null, rows, -1, null);
        }
    }

    /**
     * @param icon   left of the text, or null
     * @param color  of the text on the right
     * @param bar    0 to 1 for a thin bar under the line, or below 0
     * @param target a place an arrow on the right points to, or null
     */
    protected record Row(ItemStack icon, String left, String right, Color color, double bar, Vec3d target) {
        static Row of(String left, String right, Color color) {
            return new Row(null, left, right, color, -1, null);
        }
    }

    private List<Card> cards = List.of();

    protected CardHud(HudElementInfo<?> info) {
        super(info);
    }

    /** What to show now; empty shows nothing. Only called in a world. */
    protected abstract List<Card> cards();

    /** What to show in the HUD editor while there is nothing, so that the element can be placed. */
    protected abstract List<Card> sample();

    protected Color accent() {
        return ownColor.get() ? color.get() : Theme.color(Theme.ACCENT);
    }

    @Override
    public void tick(HudRenderer renderer) {
        cards = mc.player == null || mc.world == null ? List.of() : cards();
        if (cards.isEmpty() && isInEditor()) cards = sample();

        double width = minWidth.get() * scale.get(), height = 0;
        for (Card card : cards) {
            double widest = showTitle.get() ? text(renderer, card.title()) + pad() * 2 + text(renderer, card.value()) : 0;
            if (card.note() != null) widest = Math.max(widest, text(renderer, card.note()));
            for (Row row : card.rows()) {
                double line = text(renderer, row.left()) + pad() * 2 + text(renderer, row.right());
                if (row.icon() != null) line += line(renderer) + pad() / 2;
                if (row.target() != null) line += line(renderer);
                widest = Math.max(widest, line);
            }
            width = Math.max(width, widest + pad() * 3);
            height += height(renderer, card) + pad() / 2;
        }
        setSize(width, Math.max(1, height - pad() / 2));
    }

    @Override
    public void render(HudRenderer renderer) {
        double y = this.y;
        Color panel = Theme.color(Theme.PANEL, opacity.get()), border = Theme.color(Theme.PANEL_BORDER, opacity.get()), accent = accent();
        for (Card card : cards) {
            boolean warn = card.note() != null;
            double height = height(renderer, card), px = px(), line = line(renderer);
            if (opacity.get() > 0) {
                rounded(renderer, x, y, getWidth(), height, px, border);
                rounded(renderer, x + px, y + px, getWidth() - px * 2, height - px * 2, px, panel);
            }
            renderer.quad(x + px, y + px * 2, px * 3, height - px * 4, warn ? WARNING : accent);

            double left = x + pad() * 2, right = x + getWidth() - pad(), top = y + pad() * 0.75;
            if (showTitle.get()) {
                draw(renderer, card.title(), left, top, TEXT);
                draw(renderer, card.value(), right - text(renderer, card.value()), top, warn ? DIM : accent);
                top += line;
            }
            if (warn) {
                draw(renderer, card.note(), left, top, WARNING);
                top += line;
            }
            for (Row row : card.rows()) {
                row(renderer, row, left, right, top, accent);
                top += rowHeight(renderer, row);
            }
            if (card.graph() != null) {
                graph(renderer, card.graph(), left, right, top + pad() / 4, line * 1.5, accent);
                top += line * 1.5 + pad() / 4;
            }
            if (card.progress() >= 0) bar(renderer, left, right, top + pad() / 4, px * 3, card.progress(), warn ? WARNING : accent);
            y += height + pad() / 2;
        }
    }

    private void row(HudRenderer renderer, Row row, double left, double right, double top, Color accent) {
        double line = line(renderer), textLeft = left, textRight = right;
        if (row.icon() != null) {
            int iconX = (int) left, iconY = (int) top;
            float size = (float) (line / 16);
            // Items are drawn over the panels, which come out at the end of the frame
            renderer.post(() -> renderer.item(row.icon(), iconX, iconY, size, false));
            textLeft += line + pad() / 2;
        }
        if (row.target() != null) {
            arrow(renderer, right - line / 2, top + line / 2, line * 0.36, row.target(), accent);
            textRight -= line;
        }
        draw(renderer, row.left(), textLeft, top, DIM);
        draw(renderer, row.right(), textRight - text(renderer, row.right()), top, row.color() == null ? TEXT : row.color());
        if (row.bar() >= 0) bar(renderer, textLeft, right, top + line, px() * 2, row.bar(), row.color() == null ? accent : row.color());
    }

    /** Points where to turn: up is straight ahead. */
    private void arrow(HudRenderer renderer, double cx, double cy, double size, Vec3d target, Color color) {
        if (mc.player == null) return;
        double yaw = Math.toDegrees(Math.atan2(mc.player.getX() - target.x, target.z - mc.player.getZ()));
        double turn = Math.toRadians(yaw - mc.gameRenderer.getCamera().getYaw()), sin = Math.sin(turn), cos = Math.cos(turn);
        double tipX = cx + sin * size, tipY = cy - cos * size, backX = cx - sin * size, backY = cy + cos * size;
        double sideX = cos * size * 0.75, sideY = sin * size * 0.75;
        renderer.triangle(tipX, tipY, backX - sideX, backY - sideY, backX + sideX, backY + sideY, color);
    }

    private void graph(HudRenderer renderer, float[] values, double left, double right, double top, double height, Color accent) {
        renderer.quad(left, top + height - px(), right - left, px(), TRACK);
        double step = (right - left) / values.length;
        for (int i = 0; i < values.length; i++) {
            float value = Math.clamp(values[i], 0, 1);
            if (value <= 0) continue;
            renderer.quad(left + i * step, top + height * (1 - value), Math.max(1, step - px()), height * value, value > 0.9 ? accent : value > 0.6 ? WARNING : DANGER);
        }
    }

    private void bar(HudRenderer renderer, double left, double right, double top, double height, double part, Color color) {
        renderer.quad(left, top, right - left, height, TRACK);
        renderer.quad(left, top, (right - left) * Math.clamp(part, 0, 1), height, color);
    }

    private double height(HudRenderer renderer, Card card) {
        double height = pad() * 1.5 + line(renderer) * ((showTitle.get() ? 1 : 0) + (card.note() == null ? 0 : 1));
        for (Row row : card.rows()) height += rowHeight(renderer, row);
        if (card.graph() != null) height += line(renderer) * 1.5 + pad() / 4;
        if (card.progress() >= 0) height += pad() / 4 + px() * 3;
        return height;
    }

    private double rowHeight(HudRenderer renderer, Row row) {
        return line(renderer) + (row.bar() >= 0 ? px() * 4 : 0);
    }

    private double px() {
        return Math.max(1, scale.get());
    }

    private double pad() {
        return 8 * scale.get();
    }

    private double line(HudRenderer renderer) {
        return renderer.textHeight(shadow.get(), scale.get());
    }

    private double text(HudRenderer renderer, String text) {
        return text.isEmpty() ? 0 : renderer.textWidth(text, shadow.get(), scale.get());
    }

    private void draw(HudRenderer renderer, String text, double x, double y, Color color) {
        if (!text.isEmpty()) renderer.text(text, x, y, color, shadow.get(), scale.get());
    }

    private static void rounded(HudRenderer renderer, double x, double y, double width, double height, double corner, Color color) {
        renderer.quad(x + corner, y, width - corner * 2, corner, color);
        renderer.quad(x, y + corner, width, height - corner * 2, color);
        renderer.quad(x + corner, y + height - corner, width - corner * 2, corner, color);
    }

    /** "1h 04m", "4m 12s", "12s" */
    protected static String time(long seconds) {
        if (seconds >= 3600) return "%dh %02dm".formatted(seconds / 3600, seconds / 60 % 60);
        return seconds >= 60 ? "%dm %02ds".formatted(seconds / 60, seconds % 60) : Math.max(0, seconds) + "s";
    }

    /** "840m", "12.4km" */
    protected static String blocks(double blocks) {
        return blocks < 1000 ? Math.round(blocks) + "m" : String.format(java.util.Locale.ROOT, "%.1fkm", blocks / 1000);
    }

    protected double flatDistance(Vec3d to) {
        return Math.hypot(to.x - mc.player.getX(), to.z - mc.player.getZ());
    }
}
