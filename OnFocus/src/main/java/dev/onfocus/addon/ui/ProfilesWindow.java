package dev.onfocus.addon.ui;

import meteordevelopment.meteorclient.gui.GuiTheme;
import meteordevelopment.meteorclient.gui.WindowScreen;
import meteordevelopment.meteorclient.gui.widgets.containers.WHorizontalList;
import meteordevelopment.meteorclient.gui.widgets.containers.WTable;
import meteordevelopment.meteorclient.gui.widgets.input.WTextBox;
import meteordevelopment.meteorclient.gui.widgets.pressable.WButton;
import meteordevelopment.meteorclient.systems.modules.Module;

/** Saves the module's settings under a name and brings them back. */
public class ProfilesWindow extends WindowScreen {
    private final Module module;
    private final Runnable changed;
    private final ModuleProfiles profiles;
    private String problem;
    /** The profile whose delete button was pressed once. */
    private String deleting;

    /** @param changed run after the settings were replaced */
    public ProfilesWindow(GuiTheme theme, Module module, Runnable changed) {
        super(theme, module.title + " Profiles");
        this.module = module;
        this.changed = changed;
        profiles = new ModuleProfiles(module);
    }

    @Override
    public void initWidgets() {
        add(theme.label("Keep several sets of settings, one for every server or job.").color(theme.textSecondaryColor()));
        var names = profiles.names();
        if (!names.isEmpty()) {
            WTable table = add(theme.table()).expandX().widget();
            for (String name : names) {
                boolean current = profiles.matches(name);
                table.add(theme.label(current ? name + " (in use)" : name).color(current ? Theme.color(Theme.ACCENT) : theme.textColor())).expandCellX();
                button(table, "Load", () -> {
                    profiles.load(name);
                    changed.run();
                });
                button(table, "Save here", () -> problem = profiles.save(name) ? null : "Could not write the file, see the game log.");
                button(table, name.equals(deleting) ? "Sure?" : "Delete", () -> {
                    if (name.equals(deleting)) problem = profiles.delete(name) ? null : "Could not write the file, see the game log.";
                    deleting = name.equals(deleting) ? null : name;
                });
                table.row();
            }
        }
        add(theme.horizontalSeparator()).expandX();
        WHorizontalList row = add(theme.horizontalList()).expandX().widget();
        WTextBox name = row.add(theme.textBox("", "Name of a new profile")).expandX().minWidth(320).widget();
        Runnable save = () -> {
            String wanted = name.get().trim();
            if (wanted.isEmpty()) return;
            if (profiles.names().contains(wanted)) problem = "There is one with this name: use its Save here button.";
            else problem = profiles.save(wanted) ? null : "Could not write the file, see the game log.";
            reload();
        };
        row.add(theme.button("Save current settings")).widget().action = save;
        enterAction = save;
        if (problem != null) add(theme.label(problem).color(Theme.color(Theme.WARNING)));
    }

    private void button(WTable table, String text, Runnable action) {
        WButton button = table.add(theme.button(text)).widget();
        button.action = () -> {
            if (!text.equals("Delete") && !text.equals("Sure?")) deleting = null;
            problem = null;
            action.run();
            reload();
        };
    }
}
