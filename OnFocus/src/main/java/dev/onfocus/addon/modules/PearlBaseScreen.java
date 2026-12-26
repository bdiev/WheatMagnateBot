package dev.onfocus.addon.modules;

import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.text.Text;
import org.lwjgl.glfw.GLFW;

import java.util.List;

/**
 * Pearl Load's base menu, opened by its bind: 1-9 or a click picks a base, the wheel or the arrows
 * move the selection, and the bind again (or Enter) picks the selected one. It starts on the base
 * used last, so a double press loads there. The mouse only marks the row a click would pick: moving
 * it while double pressing must not change the base.
 */
class PearlBaseScreen extends Screen {
    private static final int ROW_HEIGHT = 16;
    private static final int PADDING = 8;
    private static final int HEADER_HEIGHT = 16;
    private static final int MIN_WIDTH = 140;

    private final PearlLoad module;
    private final List<PearlLoad.Base> bases;
    private int selected;
    /** The press that opened the menu is still held: its key repeats must not pick a base. */
    private boolean bindHeld;
    private int panelWidth;
    private int left;
    private int top;

    PearlBaseScreen(PearlLoad module, List<PearlLoad.Base> bases, PearlLoad.Base last) {
        super(Text.literal("Load pearl at"));
        this.module = module;
        this.bases = bases;
        selected = Math.max(0, bases.indexOf(last));
        bindHeld = module.keybind.isPressed();
    }

    @Override
    protected void init() {
        int widest = Math.max(textRenderer.getWidth(title), textRenderer.getWidth(hint()));
        for (int i = 0; i < bases.size(); i++) widest = Math.max(widest, textRenderer.getWidth(label(i)));
        panelWidth = Math.max(MIN_WIDTH, widest + PADDING * 2);
        left = (width - panelWidth) / 2;
        top = Math.max(0, (height - panelHeight()) / 2);
    }

    private int panelHeight() {
        return PADDING * 2 + HEADER_HEIGHT * 2 + bases.size() * ROW_HEIGHT;
    }

    private int rowsTop() {
        return top + PADDING + HEADER_HEIGHT;
    }

    private String label(int index) {
        return (index < 9 ? (index + 1) + "  " : "    ") + bases.get(index).word();
    }

    private String hint() {
        return (module.keybind.isSet() ? module.keybind.toString() : "Enter") + ": load at the selected base";
    }

    private int rowAt(double mouseX, double mouseY) {
        if (mouseX < left || mouseX >= left + panelWidth || mouseY < rowsTop()) return -1;
        int row = (int) (mouseY - rowsTop()) / ROW_HEIGHT;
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
        context.fill(left, top, left + panelWidth, top + panelHeight(), 0xD0101418);
        context.drawBorder(left, top, panelWidth, panelHeight(), 0xFF3A424C);
        context.drawTextWithShadow(textRenderer, title, left + PADDING, top + PADDING, 0xFFFFFFFF);
        int hovered = rowAt(mouseX, mouseY);
        for (int i = 0; i < bases.size(); i++) {
            int y = rowsTop() + i * ROW_HEIGHT;
            if (i == selected) context.fill(left + 2, y, left + panelWidth - 2, y + ROW_HEIGHT, 0xFF1F6F63);
            else if (i == hovered) context.fill(left + 2, y, left + panelWidth - 2, y + ROW_HEIGHT, 0x40FFFFFF);
            context.drawTextWithShadow(textRenderer, label(i), left + PADDING, y + 4, i == selected ? 0xFFFFFFFF : 0xFFC8D0D8);
        }
        context.drawTextWithShadow(textRenderer, hint(), left + PADDING, rowsTop() + bases.size() * ROW_HEIGHT + 6, 0xFF8A949E);
    }

    /** The world stays in view: no blur or dimming. */
    @Override
    public void renderBackground(DrawContext context, int mouseX, int mouseY, float delta) { }

    @Override
    public boolean shouldPause() {
        return false;
    }
}
