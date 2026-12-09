package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.SessionRefresh;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.text.OrderedText;
import net.minecraft.text.Text;
import net.minecraft.util.Util;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;
import java.util.function.Supplier;

/**
 * Shown instead of the game's disconnect screen while {@link AreaExplorer} waits to reconnect:
 * when it will, why it was dropped, and how far the run got. Its lines are asked for every frame,
 * so the countdown runs on it.
 */
public class ReconnectScreen extends Screen {
    private static final int LINE_HEIGHT = 11;

    private final Supplier<List<Text>> lines;
    private final Runnable reconnectNow, stop;
    private final Consumer<SessionRefresh.Result> signInDone;
    private Text signInInstructions;
    private ButtonWidget actionButton;

    public ReconnectScreen(Supplier<List<Text>> lines, Runnable reconnectNow, Runnable stop,
                           Consumer<SessionRefresh.Result> signInDone) {
        super(Text.literal("Area Explorer - reconnecting"));
        this.lines = lines;
        this.reconnectNow = reconnectNow;
        this.stop = stop;
        this.signInDone = signInDone;
    }

    @Override
    protected void init() {
        int y = Math.min(height - 30, height / 2 + 60);
        ButtonWidget.Builder action = signInDone == null
            ? ButtonWidget.builder(Text.literal("Reconnect now"), button -> reconnectNow.run())
            : ButtonWidget.builder(Text.literal("Sign in to Microsoft"), button -> signIn());
        actionButton = addDrawableChild(action.dimensions(width / 2 - 154, y, 150, 20).build());
        addDrawableChild(ButtonWidget.builder(Text.literal("Stop exploring"), button -> stop.run())
            .dimensions(width / 2 + 4, y, 150, 20).build());
    }

    private void signIn() {
        if (SessionRefresh.loginForCurrentProfile(code -> {
            if (client.currentScreen != this) return;
            signInInstructions = Text.literal("Enter code " + code.userCode() + " at " + code.verificationUri()
                + " and sign in as " + client.getSession().getUsername() + ".");
            client.keyboard.setClipboard(code.userCode());
            try {
                Util.getOperatingSystem().open(URI.create("https://www.microsoft.com/link?otc=" + code.userCode()));
            } catch (RuntimeException ignored) {
                // The code and address are displayed even if no browser opens.
            }
        }, result -> {
            signInInstructions = null;
            if (client.currentScreen == this) signInDone.accept(result);
        })) signInInstructions = Text.literal("Requesting a Microsoft sign-in code…");
    }

    @Override
    public void render(DrawContext context, int mouseX, int mouseY, float delta) {
        actionButton.active = signInDone == null || !SessionRefresh.running();
        super.render(context, mouseX, mouseY, delta);
        int y = Math.max(10, height / 2 - 80);
        context.drawCenteredTextWithShadow(textRenderer, title, width / 2, y, 0xFFFFFF);
        y += 2 * LINE_HEIGHT;
        List<Text> display = new ArrayList<>(lines.get());
        if (signInInstructions != null) display.add(0, signInInstructions);
        for (Text line : display) {
            if (line.getString().isEmpty()) {
                y += LINE_HEIGHT / 2;
                continue;
            }
            for (OrderedText part : textRenderer.wrapLines(line, width - 40)) {
                context.drawCenteredTextWithShadow(textRenderer, part, width / 2, y, 0xFFFFFF);
                y += LINE_HEIGHT;
            }
        }
    }

    /** Esc would leave no screen at all while the module waits; Stop exploring is the way out. */
    @Override
    public boolean shouldCloseOnEsc() {
        return false;
    }
}
