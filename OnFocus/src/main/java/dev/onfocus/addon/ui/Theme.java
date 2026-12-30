package dev.onfocus.addon.ui;

import meteordevelopment.meteorclient.utils.render.color.Color;
import net.minecraft.client.gui.DrawContext;

/** The colours and shapes every OnFocus menu, HUD element and notice is drawn with. */
public final class Theme {
    public static final int PANEL = 0xFF120F1A;
    public static final int PANEL_BORDER = 0xFF3B2F55;
    public static final int LINE = 0xFF2A2240;
    public static final int CARD = 0xFF1C1828;
    public static final int CARD_HOVER = 0xFF2A243C;
    public static final int CARD_SELECTED = 0xFF17473F;
    public static final int ACCENT = 0xFF3FE0B8;
    public static final int WARNING = 0xFFF2B84B;
    public static final int DANGER = 0xFFF0605D;
    public static final int KEY = 0xFF322A48;
    public static final int KEY_SHADE = 0xFF0C0A12;
    public static final int TEXT = 0xFFF2F0F8;
    public static final int TEXT_DIM = 0xFF9A93AD;

    private Theme() {}

    /** The same colour for Meteor's renderers. @param alpha 0 to 255 */
    public static Color color(int argb, int alpha) {
        return new Color(argb >> 16 & 255, argb >> 8 & 255, argb & 255, alpha);
    }

    public static Color color(int argb) {
        return color(argb, argb >>> 24);
    }

    /** A filled rectangle without its corner pixels. */
    public static void rounded(DrawContext context, int x1, int y1, int x2, int y2, int color) {
        context.fill(x1 + 1, y1, x2 - 1, y1 + 1, color);
        context.fill(x1, y1 + 1, x2, y2 - 1, color);
        context.fill(x1 + 1, y2 - 1, x2 - 1, y2, color);
    }
}
