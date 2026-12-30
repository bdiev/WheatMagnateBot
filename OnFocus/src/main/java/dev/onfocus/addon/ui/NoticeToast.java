package dev.onfocus.addon.ui;

import net.minecraft.client.font.TextRenderer;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.toast.Toast;
import net.minecraft.client.toast.ToastManager;
import net.minecraft.text.OrderedText;
import net.minecraft.text.Text;

import java.util.List;

/** A pop-up in the corner of the screen in the addon's own look: the module's name and what happened. */
public class NoticeToast implements Toast {
    private static final int WIDTH = 200;
    private static final int LINE_HEIGHT = 10;
    private static final int MAX_LINES = 4;

    private final String title;
    private final List<OrderedText> lines;
    private final int color;
    private final long duration;
    private Visibility visibility = Visibility.SHOW;

    public NoticeToast(TextRenderer font, String title, String text, int color, long duration) {
        this.title = title;
        this.color = color;
        this.duration = duration;
        List<OrderedText> wrapped = font.wrapLines(Text.literal(text), WIDTH - 20);
        lines = wrapped.subList(0, Math.min(MAX_LINES, wrapped.size()));
    }

    @Override
    public Visibility getVisibility() {
        return visibility;
    }

    @Override
    public void update(ToastManager manager, long time) {
        visibility = time >= duration ? Visibility.HIDE : Visibility.SHOW;
    }

    @Override
    public void draw(DrawContext context, TextRenderer font, long time) {
        int height = getHeight() - 2;
        Theme.rounded(context, 0, 0, WIDTH, height, Theme.PANEL_BORDER);
        Theme.rounded(context, 1, 1, WIDTH - 1, height - 1, Theme.PANEL);
        context.fill(1, 2, 4, height - 2, color);
        context.drawText(font, title, 10, 7, color, false);
        for (int i = 0; i < lines.size(); i++) context.drawText(font, lines.get(i), 10, 19 + i * LINE_HEIGHT, Theme.TEXT, false);
    }

    @Override
    public int getWidth() {
        return WIDTH;
    }

    @Override
    public int getHeight() {
        return 26 + lines.size() * LINE_HEIGHT;
    }
}
