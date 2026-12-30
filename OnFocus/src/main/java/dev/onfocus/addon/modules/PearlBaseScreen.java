package dev.onfocus.addon.modules;

import dev.onfocus.addon.ui.Theme;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.util.math.MatrixStack;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.text.Text;
import net.minecraft.util.Util;
import org.lwjgl.glfw.GLFW;

import java.util.List;

/**
 * Pearl Load's base menu, opened by its bind: 1-9 or a click picks a base, the wheel or the arrows
 * move the selection, and the bind again (or Enter) picks the selected one. It starts on the base
 * used last, so a double press loads there. The mouse only marks the row a click would pick: moving
 * it while double pressing must not change the base.
 */
class PearlBaseScreen extends Screen {
    private static final ItemStack PEARL = new ItemStack(Items.ENDER_PEARL);
    private static final int PADDING = 8;
    private static final int HEADER_HEIGHT = 24;
    private static final int CARD_HEIGHT = 28;
    /** From one card's top to the next one's. */
    private static final int CARD_STEP = CARD_HEIGHT + 4;
    private static final int FOOTER_HEIGHT = 20;
    private static final int KEY_SIZE = 14;
    private static final int MIN_WIDTH = 190;
    /** Where a card's text starts, past the accent bar and the number key. */
    private static final int TEXT_LEFT = 30;
    private static final int PEARL_SPACE = 28;
    private static final long OPEN_MS = 140;

    private final PearlLoad module;
    private final List<PearlLoad.Base> bases;
    private int selected;
    /** The press that opened the menu is still held: its key repeats must not pick a base. */
    private boolean bindHeld;
    private int panelWidth;
    private int left;
    private int top;
    private final long openedAt = Util.getMeasuringTimeMs();
    /** Where the selection is drawn, in cards: it slides to {@link #selected}. */
    private float shownSelection;

    PearlBaseScreen(PearlLoad module, List<PearlLoad.Base> bases, PearlLoad.Base last) {
        super(Text.literal("Load pearl at"));
        this.module = module;
        this.bases = bases;
        selected = Math.max(0, bases.indexOf(last));
        shownSelection = selected;
        bindHeld = module.keybind.isPressed();
    }

    @Override
    protected void init() {
        int widest = PADDING * 2 + footerWidth();
        for (PearlLoad.Base base : bases) {
            int text = Math.max(textRenderer.getWidth(base.word()), textRenderer.getWidth(base.loader()));
            widest = Math.max(widest, PADDING * 2 + TEXT_LEFT + text + PEARL_SPACE);
        }
        panelWidth = Math.max(MIN_WIDTH, widest);
        left = (width - panelWidth) / 2;
        top = Math.max(0, (height - panelHeight()) / 2);
    }

    private int panelHeight() {
        return PADDING * 2 + HEADER_HEIGHT + bases.size() * CARD_STEP + FOOTER_HEIGHT;
    }

    private int cardsTop() {
        return top + PADDING + HEADER_HEIGHT;
    }

    private String bindName() {
        return module.keybind.isSet() ? module.keybind.toString() : "Enter";
    }

    private int keyWidth(String key) {
        return Math.max(KEY_SIZE, textRenderer.getWidth(key) + 8);
    }

    private int footerWidth() {
        return keyWidth(bindName()) + 5 + textRenderer.getWidth("Load") + 16 + textRenderer.getWidth("Close") + 5 + keyWidth("Esc");
    }

    private int rowAt(double mouseX, double mouseY) {
        double y = mouseY - cardsTop();
        if (mouseX < left + PADDING || mouseX >= left + panelWidth - PADDING || y < 0 || y % CARD_STEP >= CARD_HEIGHT) return -1;
        int row = (int) (y / CARD_STEP);
        return row < bases.size() ? row : -1;
    }

    @Override
    public void tick() {
        if (!module.keybind.isPressed()) bindHeld = false;
        // A loader got ready (or a request was typed by hand) meanwhile: the bind is needed for that now
        if (!module.canPickBase()) close();
    }

    @Override
    public boolean keyPressed(int keyCode, int scanCode, int modifiers) {
        if (module.keybind.matches(true, keyCode, modifiers)) {
            if (!bindHeld) pick(selected);
            return true;
        }
        int digit = -1;
        if (keyCode >= GLFW.GLFW_KEY_1 && keyCode <= GLFW.GLFW_KEY_9) digit = keyCode - GLFW.GLFW_KEY_1;
        else if (keyCode >= GLFW.GLFW_KEY_KP_1 && keyCode <= GLFW.GLFW_KEY_KP_9) digit = keyCode - GLFW.GLFW_KEY_KP_1;
        if (digit != -1) {
            if (digit < bases.size()) pick(digit);
            return true;
        }
        switch (keyCode) {
            case GLFW.GLFW_KEY_ENTER, GLFW.GLFW_KEY_KP_ENTER -> pick(selected);
            case GLFW.GLFW_KEY_UP -> move(-1);
            case GLFW.GLFW_KEY_DOWN -> move(1);
            default -> {
                return super.keyPressed(keyCode, scanCode, modifiers);
            }
        }
        return true;
    }

    @Override
    public boolean keyReleased(int keyCode, int scanCode, int modifiers) {
        if (module.keybind.isKey() && keyCode == module.keybind.getValue()) bindHeld = false;
        return super.keyReleased(keyCode, scanCode, modifiers);
    }

    @Override
    public boolean mouseClicked(double mouseX, double mouseY, int button) {
        int row = rowAt(mouseX, mouseY);
        if (button == GLFW.GLFW_MOUSE_BUTTON_LEFT && row != -1) pick(row);
        else if (module.keybind.matches(false, button, 0)) pick(selected);
        else return super.mouseClicked(mouseX, mouseY, button);
        return true;
    }

    @Override
    public boolean mouseScrolled(double mouseX, double mouseY, double horizontalAmount, double verticalAmount) {
        if (verticalAmount != 0) move(verticalAmount > 0 ? -1 : 1);
        return true;
    }

    private void move(int by) {
        selected = Math.floorMod(selected + by, bases.size());
    }

    private void pick(int index) {
        close();
        module.loadAt(bases.get(index));
    }

    @Override
    public void render(DrawContext context, int mouseX, int mouseY, float delta) {
        super.render(context, mouseX, mouseY, delta);
        shownSelection += (selected - shownSelection) * Math.min(1f, delta * 0.6f);
        if (Math.abs(selected - shownSelection) < 0.01f) shownSelection = selected;

        // Grows to its size on opening, fast at first
        float remaining = 1f - Math.min(1f, (Util.getMeasuringTimeMs() - openedAt) / (float) OPEN_MS);
        float scale = 1f - 0.12f * remaining * remaining;
        MatrixStack matrices = context.getMatrices();
        matrices.push();
        matrices.translate(width / 2f, height / 2f, 0f);
        matrices.scale(scale, scale, 1f);
        matrices.translate(-width / 2f, -height / 2f, 0f);

        int right = left + panelWidth;
        int bottom = top + panelHeight();
        Theme.rounded(context, left - 1, top - 1, right + 1, bottom + 1, Theme.PANEL_BORDER);
        Theme.rounded(context, left, top, right, bottom, Theme.PANEL);

        context.drawItem(PEARL, left + PADDING, top + PADDING - 1);
        context.drawTextWithShadow(textRenderer, title, left + PADDING + 22, top + PADDING + 3, Theme.TEXT);

        int hovered = rowAt(mouseX, mouseY);
        int cardLeft = left + PADDING;
        int cardRight = right - PADDING;
        for (int i = 0; i < bases.size(); i++) {
            int y = cardsTop() + i * CARD_STEP;
            Theme.rounded(context, cardLeft, y, cardRight, y + CARD_HEIGHT, i == hovered ? Theme.CARD_HOVER : Theme.CARD);
        }
        int selectionY = cardsTop() + Math.round(shownSelection * CARD_STEP);
        Theme.rounded(context, cardLeft, selectionY, cardRight, selectionY + CARD_HEIGHT, Theme.CARD_SELECTED);
        context.fill(cardLeft, selectionY + 1, cardLeft + 2, selectionY + CARD_HEIGHT - 1, Theme.ACCENT);

        for (int i = 0; i < bases.size(); i++) {
            int y = cardsTop() + i * CARD_STEP;
            PearlLoad.Base base = bases.get(i);
            if (i < 9) key(context, String.valueOf(i + 1), cardLeft + 8, y + (CARD_HEIGHT - KEY_SIZE) / 2, i == selected ? Theme.ACCENT : Theme.TEXT);
            context.drawTextWithShadow(textRenderer, base.word(), cardLeft + TEXT_LEFT, y + 5, Theme.TEXT);
            context.drawText(textRenderer, base.loader(), cardLeft + TEXT_LEFT, y + 16, Theme.TEXT_DIM, false);
            if (i == selected) context.drawItem(PEARL, cardRight - 22, y + (CARD_HEIGHT - 16) / 2);
        }

        int lineY = cardsTop() + bases.size() * CARD_STEP + 2;
        context.fill(cardLeft, lineY, cardRight, lineY + 1, Theme.LINE);
        int footerY = lineY + 6;
        key(context, bindName(), cardLeft, footerY, Theme.TEXT);
        context.drawText(textRenderer, "Load", cardLeft + keyWidth(bindName()) + 5, footerY + 3, Theme.TEXT_DIM, false);
        int escLeft = cardRight - keyWidth("Esc");
        key(context, "Esc", escLeft, footerY, Theme.TEXT);
        context.drawText(textRenderer, "Close", escLeft - 5 - textRenderer.getWidth("Close"), footerY + 3, Theme.TEXT_DIM, false);
        matrices.pop();
    }

    /** A keyboard key with its name, {@link #KEY_SIZE} high. */
    private void key(DrawContext context, String name, int x, int y, int color) {
        int w = keyWidth(name);
        Theme.rounded(context, x, y + 1, x + w, y + KEY_SIZE + 1, Theme.KEY_SHADE);
        Theme.rounded(context, x, y, x + w, y + KEY_SIZE - 1, Theme.KEY);
        context.drawText(textRenderer, name, x + (w - textRenderer.getWidth(name) + 1) / 2, y + 3, color, false);
    }

    /** The world stays in view: no blur or dimming. */
    @Override
    public void renderBackground(DrawContext context, int mouseX, int mouseY, float delta) { }

    @Override
    public boolean shouldPause() {
        return false;
    }
}
