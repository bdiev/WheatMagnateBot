package dev.onfocus.addon.ui;

import dev.onfocus.addon.hud.ModuleStatus;
import dev.onfocus.addon.modules.BotHandoff;
import dev.onfocus.addon.modules.SetShulker;
import meteordevelopment.meteorclient.events.meteor.ActiveModulesChangedEvent;
import meteordevelopment.meteorclient.events.meteor.ModuleBindChangedEvent;
import meteordevelopment.meteorclient.gui.GuiTheme;
import meteordevelopment.meteorclient.gui.WidgetScreen;
import meteordevelopment.meteorclient.gui.WindowScreen;
import meteordevelopment.meteorclient.gui.renderer.GuiRenderer;
import meteordevelopment.meteorclient.gui.themes.meteor.MeteorGuiTheme;
import meteordevelopment.meteorclient.gui.utils.Cell;
import meteordevelopment.meteorclient.gui.widgets.WKeybind;
import meteordevelopment.meteorclient.gui.widgets.WLabel;
import meteordevelopment.meteorclient.gui.widgets.WWidget;
import meteordevelopment.meteorclient.gui.widgets.containers.WContainer;
import meteordevelopment.meteorclient.gui.widgets.containers.WHorizontalList;
import meteordevelopment.meteorclient.gui.widgets.containers.WSection;
import meteordevelopment.meteorclient.gui.widgets.containers.WTable;
import meteordevelopment.meteorclient.gui.widgets.containers.WVerticalList;
import meteordevelopment.meteorclient.gui.widgets.containers.WView;
import meteordevelopment.meteorclient.gui.widgets.input.WTextBox;
import meteordevelopment.meteorclient.gui.widgets.pressable.WButton;
import meteordevelopment.meteorclient.gui.widgets.pressable.WCheckbox;
import meteordevelopment.meteorclient.gui.widgets.pressable.WFavorite;
import meteordevelopment.meteorclient.gui.widgets.pressable.WPressable;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.settings.Settings;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.misc.NbtUtils;
import meteordevelopment.meteorclient.utils.render.color.Color;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.nbt.NbtCompound;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import static meteordevelopment.meteorclient.MeteorClient.mc;
import static meteordevelopment.meteorclient.utils.Utils.getWindowHeight;
import static meteordevelopment.meteorclient.utils.Utils.getWindowWidth;

/**
 * The window of every OnFocus module, in place of Meteor's: a switch with what the module does right now, what it
 * lacks to work, a search, the settings in tabs with the fine tuning folded away, and the meaning of the setting
 * under the mouse at the bottom. The head and the foot stay in place while the settings scroll.
 */
public class ModuleWindow extends WindowScreen {
    private static final double WIDTH = 660;
    private static final int SEARCH_FROM = 8;
    private static final int MAX_HELP_LINES = 5;
    private static final String CHANGED = "Changed", MORE = "More";

    /** The tab each module's window was left on, and the modules whose fine tuning is shown, until the game is closed. */
    private static final Map<String, String> LAST_TAB = new HashMap<>();
    private static final Set<String> SHOW_ADVANCED = new HashSet<>();

    private final Module module;
    private final ModuleLayout layout;
    private final int settingCount;

    private WVerticalList head, checksList, tabRows, bodyHolder, foot;
    private WView body;
    private Chip power;
    private WLabel state;
    private Bar bar;
    private WKeybind keybind;
    private Help help;
    private WButton reset;

    private String tab;
    private String search = "";
    /** The settings in the body now, with the row each is in. */
    private final Map<Setting<?>, List<Cell<?>>> rows = new HashMap<>();
    private final List<Setting<?>> shown = new ArrayList<>();
    private List<Readiness.Check> checks = List.of();
    private int changed = -1, ticks;
    private boolean resetAsked;

    public ModuleWindow(GuiTheme theme, Module module) {
        super(theme, theme.favorite(module.favorite), module.title);
        ((WFavorite) window.icon).action = () -> module.favorite = ((WFavorite) window.icon).checked;
        this.module = module;
        layout = ModuleLayout.of(module);
        settingCount = layout.tabs().stream().flatMap(tab -> tab.sections().stream()).mapToInt(section -> section.settings().size()).sum();
        tab = LAST_TAB.getOrDefault(module.name, layout.tabs().getFirst().title());
        // From the top, so the tabs don't jump when another one is longer
        if (window.parent instanceof WContainer root) {
            root.cells.removeIf(cell -> cell.widget() == window);
            WVerticalList column = root.add(theme.verticalList()).centerX().top().widget();
            column.add(new Gap(28));
            column.cells.add(new Cell<>(window));
            window.parent = column;
        }
    }

    private double width() {
        return Math.min(WIDTH, (getWindowWidth() - 80) / theme.scale(1));
    }

    // ---- Building ----

    @Override
    public void initWidgets() {
        checks = List.of();
        changed = -1;
        resetAsked = false;
        search = "";
        head = add(theme.verticalList()).expandX().widget();
        head.minWidth = width();
        head.add(theme.label(module.description, width()).color(theme.textSecondaryColor()));

        WHorizontalList row = head.add(theme.horizontalList()).expandX().widget();
        power = row.add(new Chip("", module::toggle)).widget();
        state = row.add(theme.label("")).expandCellX().padLeft(6).widget();
        row.add(theme.label("Key").color(theme.textSecondaryColor()));
        keybind = row.add(theme.keybind(module.keybind)).widget();
        keybind.actionOnSet = () -> Modules.get().setModuleToBind(module);
        WButton unbind = row.add(theme.button(GuiRenderer.RESET)).widget();
        unbind.action = keybind::resetBind;
        unbind.tooltip = "Remove the key";
        bar = head.add(new Bar()).expandX().widget();
        checksList = head.add(theme.verticalList()).expandX().widget();

        if (settingCount >= SEARCH_FROM) {
            WHorizontalList find = head.add(theme.horizontalList()).expandX().widget();
            find.add(theme.label("Search " + settingCount + " settings").color(theme.textSecondaryColor()));
            WTextBox box = find.add(theme.textBox("")).expandX().widget();
            // Until the next frame it is only as wide as it has to be, and text typed meanwhile would scroll out of it
            box.minWidth = width() / 2;
            box.action = () -> {
                search = box.get().trim();
                fillTabs();
                fillBody(true);
            };
        }
        tabRows = head.add(theme.verticalList()).expandX().widget();

        bodyHolder = add(theme.verticalList()).expandX().widget();

        foot = add(theme.verticalList()).expandX().widget();
        foot.add(theme.horizontalSeparator()).expandX();
        help = foot.add(new Help()).expandX().widget();
        WHorizontalList buttons = foot.add(theme.horizontalList()).expandX().widget();
        if (settingCount > 0) {
            WButton profiles = buttons.add(theme.button("Profiles")).widget();
            profiles.action = () -> mc.setScreen(new ProfilesWindow(theme, module, this::reload));
            profiles.tooltip = "Save the settings under a name and bring them back";
            reset = buttons.add(theme.button("Reset all")).expandCellX().widget();
            reset.action = this::resetAll;
            WButton copy = buttons.add(theme.button(GuiRenderer.COPY)).widget();
            copy.action = this::toClipboard;
            copy.tooltip = "Copy the settings";
            WButton paste = buttons.add(theme.button(GuiRenderer.PASTE)).widget();
            paste.action = this::fromClipboard;
            paste.tooltip = "Paste copied settings";
        }

        refresh();
        fillTabs();
        fillBody(true);
    }

    private void fillTabs() {
        tabRows.clear();
        List<String> titles = new ArrayList<>();
        for (ModuleLayout.Tab each : layout.tabs()) titles.add(each.title());
        if (titles.size() > 1) titles.add(MORE);
        if (changed > 0 && settingCount >= SEARCH_FROM) titles.add(CHANGED);
        if (!titles.contains(tab)) tab = titles.getFirst();
        // Every place with a hit is listed, so the tabs have nothing to say
        if (!search.isEmpty() || titles.size() == 1) return;
        double room = theme.scale(width()), used = Double.MAX_VALUE;
        WHorizontalList row = null;
        for (String title : titles) {
            Chip chip = new Chip(title.equals(CHANGED) ? CHANGED + " " + changed : title, () -> open(title));
            chip.selected = title.equals(tab);
            double wide = theme.textWidth(chip.text) + theme.pad() * 4 + theme.scale(4);
            if (row == null || used + wide > room) {
                row = tabRows.add(theme.horizontalList()).widget();
                used = 0;
            }
            row.add(chip);
            used += wide;
        }
    }

    public void open(String title) {
        tab = title;
        LAST_TAB.put(module.name, title);
        fillTabs();
        fillBody(true);
    }

    /** @param fromTop another page: a rebuilt one keeps its place */
    private void fillBody(boolean fromTop) {
        rows.clear();
        shown.clear();
        if (fromTop || body == null) {
            bodyHolder.clear();
            body = bodyHolder.add(theme.view()).expandX().widget();
        } else body.clear();

        if (!search.isEmpty()) fillSearch();
        else if (tab.equals(CHANGED)) fillChanged();
        else if (tab.equals(MORE)) fillMore();
        else for (ModuleLayout.Tab each : layout.tabs()) if (each.title().equals(tab)) fillTab(each);

        alignLabels();
        int lines = 1;
        for (Setting<?> setting : shown) lines = Math.max(lines, help.wrap(setting.description).size());
        help.lines = Math.min(MAX_HELP_LINES, lines);
        fitBody();
    }

    private void fillTab(ModuleLayout.Tab page) {
        boolean all = SHOW_ADVANCED.contains(module.name);
        // Nothing but fine tuning: it would be an empty page
        boolean only = page.sections().stream().flatMap(section -> section.settings().stream()).allMatch(setting -> layout.advanced().contains(setting.name));
        int hidden = 0, advanced = 0;
        for (ModuleLayout.Section section : page.sections()) {
            List<Setting<?>> settings = new ArrayList<>();
            for (Setting<?> setting : section.settings()) {
                boolean fine = layout.advanced().contains(setting.name) && setting.isVisible() && !only;
                if (fine) advanced++;
                // One that was changed is never hidden: it would work unseen
                if (fine && !all && !setting.wasChanged()) hidden++;
                else settings.add(setting);
            }
            addSettings(page.sections().size() > 1 ? section.title() : null, settings);
        }
        if (settingCount == 0) body.add(theme.label("This module has no settings.").color(theme.textSecondaryColor()));
        if (hidden > 0 || all && advanced > 0) {
            WButton more = body.add(theme.button(all ? "Hide fine tuning" : "Show fine tuning (" + hidden + ")")).widget();
            more.action = () -> {
                if (!SHOW_ADVANCED.remove(module.name)) SHOW_ADVANCED.add(module.name);
                later(() -> fillBody(false));
            };
        }
        // Its own buttons are part of what a module without tabs shows
        if (layout.tabs().size() == 1) {
            addModuleWidget();
            addKeyAndChat(body.add(theme.section("Key and chat", settingCount == 0)).expandX().widget());
        }
    }

    private void fillSearch() {
        for (ModuleLayout.Tab each : layout.tabs()) for (ModuleLayout.Section section : each.sections()) {
            List<Setting<?>> found = new ArrayList<>();
            for (Setting<?> setting : section.settings()) if (matches(setting)) found.add(setting);
            addSettings(each.title().equals(section.title()) || layout.tabs().size() == 1 ? section.title() : each.title() + " - " + section.title(), found);
        }
        if (shown.isEmpty()) body.add(theme.label("Nothing found for \"" + search + "\".").color(theme.textSecondaryColor()));
    }

    /** Every word is in the name or the description. */
    private boolean matches(Setting<?> setting) {
        String text = (setting.title + " " + setting.name + " " + setting.description).toLowerCase(Locale.ROOT);
        for (String word : search.toLowerCase(Locale.ROOT).split("\\s+")) if (!text.contains(word)) return false;
        return true;
    }

    private void fillChanged() {
        for (ModuleLayout.Tab each : layout.tabs()) for (ModuleLayout.Section section : each.sections()) {
            List<Setting<?>> own = new ArrayList<>();
            for (Setting<?> setting : section.settings()) if (setting.wasChanged()) own.add(setting);
            addSettings(each.title().equals(section.title()) || layout.tabs().size() == 1 ? section.title() : each.title() + " - " + section.title(), own);
        }
        if (shown.isEmpty()) body.add(theme.label("Nothing differs from the defaults.").color(theme.textSecondaryColor()));
    }

    /** What isn't a setting: the module's own lists and buttons, and how its key and its messages work. */
    private void fillMore() {
        addModuleWidget();
        addKeyAndChat(body);
    }

    private void addKeyAndChat(WContainer to) {
        WTable table = to.add(theme.table()).expandX().widget();
        table.add(theme.label("Turn off when the key is released"));
        WCheckbox release = table.add(theme.checkbox(module.toggleOnBindRelease)).expandCellX().widget();
        release.action = () -> module.toggleOnBindRelease = release.checked;
        table.row();
        table.add(theme.label("Say in the chat when turned on or off"));
        WCheckbox feedback = table.add(theme.checkbox(module.chatFeedback)).expandCellX().widget();
        feedback.action = () -> module.chatFeedback = feedback.checked;
    }

    private void addModuleWidget() {
        WWidget own = module.getWidget(theme);
        if (own == null) return;
        if (!body.cells.isEmpty()) body.add(theme.horizontalSeparator()).expandX();
        Cell<WWidget> cell = body.add(own);
        if (own instanceof WContainer) cell.expandX();
        if (layout.tabs().size() > 1) body.add(theme.horizontalSeparator()).expandX();
    }

    /** Meteor makes the rows, so every kind of setting looks and works as anywhere else. */
    private void addSettings(String title, List<Setting<?>> settings) {
        if (settings.isEmpty()) return;
        Settings page = new Settings();
        SettingGroup group = page.createGroup(title == null ? "" : title);
        for (Setting<?> setting : settings) group.add(setting);
        WWidget made = theme.settings(page);
        shown.addAll(settings);
        // Out of the section Meteor puts them in: a page with one group needs no heading
        WTable table = null;
        if (made instanceof WVerticalList list && !list.cells.isEmpty() && list.cells.getFirst().widget() instanceof WSection section) {
            for (Cell<?> cell : section.cells) if (cell.widget() instanceof WTable found) table = found;
        } else if (made instanceof WVerticalList list && list.cells.isEmpty()) return; // all of them hidden
        if (table == null) {
            body.add(made).expandX();
            return;
        }
        int row = 0;
        for (Setting<?> setting : settings) {
            if (!setting.lastWasVisible) continue;
            List<Cell<?>> cells = table.getRow(row++);
            if (cells == null) break;
            rows.put(setting, cells);
            // Told at the bottom of the window, where a long one fits
            cells.getFirst().widget().tooltip = null;
        }
        if (title == null) body.add(table).expandX();
        else body.add(theme.section(title, true)).expandX().widget().add(table).expandX();
    }

    /** The controls of all sections start at the same place. */
    private void alignLabels() {
        double widest = 0;
        for (Setting<?> setting : rows.keySet()) widest = Math.max(widest, theme.textWidth(setting.title));
        for (List<Cell<?>> cells : rows.values()) cells.getFirst().widget().minWidth = widest / theme.scale(1);
    }

    /** The settings get what the head and the foot leave of the screen. */
    private void fitBody() {
        if (body == null) return;
        head.calculateSize();
        foot.calculateSize();
        body.maxHeight = Math.max(theme.scale(120), getWindowHeight() - theme.scale(128) - head.height - foot.height - theme.scale(24));
        body.invalidate();
    }

    @Override
    public void resize(net.minecraft.client.MinecraftClient client, int width, int height) {
        super.resize(client, width, height);
        fitBody();
    }

    /** Widgets can't be replaced while one of them handles the click. */
    private void later(Runnable action) {
        mc.send(() -> {
            if (mc.currentScreen == this) action.run();
        });
    }

    // ---- Keeping up ----

    @Override
    public void tick() {
        super.tick();
        ticks++;
        for (Setting<?> setting : shown) {
            if (setting.isVisible() == setting.lastWasVisible) continue;
            fillBody(false);
            break;
        }
        refresh();
    }

    private void refresh() {
        boolean on = module.isActive();
        boolean always = module instanceof SetShulker || module instanceof BotHandoff;
        power.set(always ? "Always on" : on ? "Turn off" : "Turn on");
        power.selected = on;
        power.color = on ? Theme.color(Theme.ACCENT) : null;

        ModuleStatus status = on && module instanceof ModuleStatus.Source source ? source.status() : null;
        String info = on ? module.getInfoString() : null;
        String text = status != null ? status.text() : info != null && !info.isBlank() ? info : on ? "On" : "Off";
        String pause = status == null ? null : status.pause();
        // Of course one is: this window
        if ("a screen is open".equals(pause)) pause = null;
        double room = theme.scale(width()) - power.width - keybind.width - theme.scale(130);
        if (theme.textWidth(text) > room) {
            while (text.length() > 1 && theme.textWidth(text + "...") > room) text = text.substring(0, text.length() - 1);
            text += "...";
        }
        state.set(text);
        state.color(pause != null ? Theme.color(Theme.WARNING) : on ? Theme.color(Theme.ACCENT) : theme.textSecondaryColor());
        bar.progress = status == null ? -1 : status.progress();

        if (ticks % 10 == 0) {
            List<Readiness.Check> now = new ArrayList<>();
            if (pause != null) now.add(new Readiness.Check(Readiness.Level.WARNING, "Waits: " + pause));
            if (module instanceof Readiness ready && mc.player != null && mc.world != null) now.addAll(ready.readiness());
            if (!now.equals(checks)) {
                checks = now;
                fillChecks();
                fitBody();
            }
        }
        int count = 0;
        for (SettingGroup group : module.settings) for (Setting<?> setting : group) if (setting.wasChanged()) count++;
        if (count != changed) {
            changed = count;
            // The page of changed ones is left as it is while it's open, or a row would go as soon as it's reset
            if (tabRows != null && !(tab.equals(CHANGED) && count == 0)) fillTabs();
        }
    }

    private void fillChecks() {
        checksList.clear();
        for (Readiness.Check check : checks) {
            Color color = Theme.color(switch (check.level()) {
                case OK -> Theme.ACCENT;
                case WARNING -> Theme.WARNING;
                case MISSING -> Theme.DANGER;
            });
            WHorizontalList row = checksList.add(theme.horizontalList()).widget();
            row.add(new Dot(color)).centerY().padRight(4);
            row.add(theme.label(check.text(), width() - 30).color(check.level() == Readiness.Level.OK ? theme.textSecondaryColor() : color));
        }
    }

    private void resetAll() {
        if (!resetAsked) {
            resetAsked = true;
            reset.set("Reset all " + changed + " changed?");
            return;
        }
        module.settings.reset();
        later(this::reload);
    }

    @EventHandler
    private void onModuleBindChanged(ModuleBindChangedEvent event) {
        keybind.reset();
    }

    @EventHandler
    private void onActiveModulesChanged(ActiveModulesChangedEvent event) {
        refresh();
    }

    @Override
    public boolean shouldCloseOnEsc() {
        return !Modules.get().isBinding();
    }

    // ---- The clipboard, in the form Meteor's own window reads ----

    @Override
    public boolean toClipboard() {
        NbtCompound tag = new NbtCompound();
        tag.putString("name", module.name);
        NbtCompound settings = module.settings.toTag();
        if (!settings.isEmpty()) tag.put("settings", settings);
        return NbtUtils.toClipboard(tag);
    }

    @Override
    public boolean fromClipboard() {
        NbtCompound tag = NbtUtils.fromClipboard();
        if (tag == null || !tag.getString("name").equals(module.name)) return false;
        module.settings.fromTag(tag.getCompound("settings"));
        if (parent instanceof WidgetScreen screen) screen.reload();
        later(this::reload);
        return true;
    }

    // ---- Widgets ----

    private Color accent() {
        return theme instanceof MeteorGuiTheme meteor ? meteor.accentColor.get() : Theme.color(Theme.ACCENT);
    }

    /** A flat button that can be marked as the chosen one. */
    private class Chip extends WPressable {
        private String text;
        private boolean selected;
        private Color color;

        Chip(String text, Runnable action) {
            this.text = text;
            // Widgets can't be replaced while the click is still on its way through them
            this.action = () -> later(action);
        }

        void set(String text) {
            if (!text.equals(this.text)) invalidate();
            this.text = text;
        }

        @Override
        protected void onCalculateSize() {
            width = theme.textWidth(text) + pad() * 4;
            height = theme.textHeight() + pad() * 2;
        }

        @Override
        protected void onRender(GuiRenderer renderer, double mouseX, double mouseY, double delta) {
            Color own = color != null ? color : accent();
            boolean main = this == power;
            int alpha = selected ? 110 : mouseOver ? 60 : main ? 45 : 25;
            Color fill = selected ? new Color(own.r, own.g, own.b, alpha) : new Color(255, 255, 255, alpha);
            renderer.quad(x, y, width, height, fill);
            if (selected || main) {
                double line = theme.scale(2);
                renderer.quad(x, y + height - line, width, line, selected ? new Color(own.r, own.g, own.b, 255) : theme.textSecondaryColor());
            }
            renderer.text(text, x + pad() * 2, y + pad(), selected || mouseOver || main ? theme.textColor() : theme.textSecondaryColor(), false);
        }
    }

    /** How far the work is; takes its place without one too, so nothing moves when the work starts. */
    private class Bar extends WWidget {
        private double progress = -1;

        @Override
        protected void onCalculateSize() {
            height = module instanceof ModuleStatus.Source ? theme.scale(4) : 0;
        }

        @Override
        protected void onRender(GuiRenderer renderer, double mouseX, double mouseY, double delta) {
            if (progress < 0) return;
            renderer.quad(x, y, width, height, new Color(255, 255, 255, 30));
            renderer.quad(x, y, width * Math.min(1, progress), height, Theme.color(Theme.ACCENT));
        }
    }

    private static class Gap extends WWidget {
        private final double high;

        Gap(double high) {
            this.high = high;
        }

        @Override
        protected void onCalculateSize() {
            height = theme.scale(high);
        }
    }

    private static class Dot extends WWidget {
        private final Color color;

        Dot(Color color) {
            this.color = color;
        }

        @Override
        protected void onCalculateSize() {
            width = height = theme.scale(8);
        }

        @Override
        protected void onRender(GuiRenderer renderer, double mouseX, double mouseY, double delta) {
            renderer.quad(x, y, width, height, GuiRenderer.CIRCLE, color);
        }
    }

    /** What the setting under the mouse does. As high as the longest text of the page, so the window keeps still. */
    private class Help extends WWidget {
        private int lines = 1;
        private String wrapped;
        private List<String> parts = List.of();

        List<String> wrap(String text) {
            List<String> made = new ArrayList<>();
            StringBuilder line = new StringBuilder();
            double room = theme.scale(ModuleWindow.this.width());
            for (String word : text.split(" ")) {
                if (!line.isEmpty() && theme.textWidth(line + " " + word) > room) {
                    made.add(line.toString());
                    line.setLength(0);
                }
                if (!line.isEmpty()) line.append(' ');
                line.append(word);
            }
            made.add(line.toString());
            return made;
        }

        @Override
        protected void onCalculateSize() {
            height = theme.textHeight() * lines;
        }

        @Override
        protected void onRender(GuiRenderer renderer, double mouseX, double mouseY, double delta) {
            String text = settingCount == 0 ? "" : "Point at a setting to see what it does.";
            if (body.mouseOver) for (Map.Entry<Setting<?>, List<Cell<?>>> row : rows.entrySet()) {
                Cell<?> first = row.getValue().getFirst();
                if (mouseY >= first.y && mouseY < first.y + first.height) text = row.getKey().description;
            }
            if (!text.equals(wrapped)) {
                wrapped = text;
                parts = wrap(text);
            }
            for (int i = 0; i < Math.min(parts.size(), lines); i++) {
                renderer.text(i == lines - 1 && parts.size() > lines ? parts.get(i) + "..." : parts.get(i), x, y + i * theme.textHeight(), theme.textSecondaryColor(), false);
            }
        }
    }
}
