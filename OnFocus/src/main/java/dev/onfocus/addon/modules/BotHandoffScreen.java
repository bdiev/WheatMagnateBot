package dev.onfocus.addon.modules;

import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.screen.ScreenTexts;
import net.minecraft.text.Text;

/** Shown while the connection is held for a bot to leave the server: a line of status and Cancel. */
public class BotHandoffScreen extends Screen {
    private final Runnable onCancel;
    private Text status = Text.literal("Asking the site about this profile...");

    public BotHandoffScreen(Runnable onCancel) {
        super(Text.literal("Bot Handoff"));
        this.onCancel = onCancel;
    }

    public void setStatus(String text) {
        status = Text.literal(text);
    }

    @Override
    protected void init() {
        addDrawableChild(ButtonWidget.builder(ScreenTexts.CANCEL, button -> onCancel.run())
            .dimensions(width / 2 - 100, height / 2 + 20, 200, 20)
            .build());
    }

    @Override
    public void render(DrawContext context, int mouseX, int mouseY, float delta) {
        super.render(context, mouseX, mouseY, delta);
        context.drawCenteredTextWithShadow(textRenderer, title, width / 2, height / 2 - 30, 0xFFFFFF);
        context.drawCenteredTextWithShadow(textRenderer, status, width / 2, height / 2 - 12, 0xAAAAAA);
    }

    @Override
    public void close() {
        onCancel.run();
    }
}
