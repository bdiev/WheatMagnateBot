package dev.onfocus.addon.commands;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import dev.onfocus.addon.hud.*;
import meteordevelopment.meteorclient.commands.Command;
import meteordevelopment.meteorclient.systems.hud.Hud;
import meteordevelopment.meteorclient.systems.hud.HudElement;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import meteordevelopment.meteorclient.systems.hud.XAnchor;
import meteordevelopment.meteorclient.systems.hud.YAnchor;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.Utils;
import net.minecraft.command.CommandSource;

import java.util.ArrayList;
import java.util.List;

/** {@code .onfocus-hud add|remove [element]}: puts the addon's HUD elements on screen without the editor, side by side. */
public class HudCommand extends Command {
    private static final int TOP = 130, GAP = 8, COLUMN = 350;

    /** @param right on the right side of the screen; @param height about what it takes in the usual size */
    private record Place(HudElementInfo<?> info, boolean right, int height) {}

    private static final List<Place> PLACES = List.of(
        new Place(WorkHud.INFO, false, 120), new Place(FlightHud.INFO, false, 115), new Place(SuppliesHud.INFO, false, 175), new Place(GearHud.INFO, false, 180),
        new Place(PlayersHud.INFO, true, 160), new Place(FindsHud.INFO, true, 140), new Place(DeathHud.INFO, true, 80), new Place(SessionHud.INFO, true, 100),
        new Place(ServerHud.INFO, true, 115), new Place(NoticesHud.INFO, true, 120));

    public HudCommand() {
        super("onfocus-hud", "Puts OnFocus HUD elements on the screen, all or one, or takes them off. Move and set them up in Meteor's HUD editor.");
    }

    public static void register() {
        for (Place place : PLACES) Hud.get().register(place.info());
    }

    @Override
    public void build(LiteralArgumentBuilder<CommandSource> builder) {
        LiteralArgumentBuilder<CommandSource> add = literal("add"), remove = literal("remove");
        add.executes(context -> add(null));
        remove.executes(context -> remove(null));
        for (Place place : PLACES) {
            add.then(literal(place.info().name).executes(context -> add(place.info())));
            remove.then(literal(place.info().name).executes(context -> remove(place.info())));
        }
        builder.then(add).then(remove);
    }

    private int add(HudElementInfo<?> only) {
        int added = 0, window = Utils.getWindowHeight();
        // Over the chat on the left; under Meteor's list of active modules on the right
        int[] top = {TOP, Math.min(window / 3, Math.max(TOP, 30 + Modules.get().getActive().size() * 20))};
        int[] bottom = {Math.max(500, window * 53 / 100), window - 60};
        int[] y = top.clone(), column = {0, 0};
        for (Place place : PLACES) {
            int side = place.right() ? 1 : 0;
            if (y[side] > top[side] && y[side] + place.height() > bottom[side]) {
                y[side] = top[side];
                column[side]++;
            }
            if ((only == null || only == place.info()) && find(place.info()).isEmpty()) {
                int x = 4 + column[side] * COLUMN;
                Hud.get().add(place.info(), side == 1 ? -x : x, y[side], side == 1 ? XAnchor.Right : XAnchor.Left, YAnchor.Top);
                added++;
            }
            y[side] += place.height() + GAP;
        }
        Hud.get().active = true;
        if (added == 0) info("Already on the screen.");
        else info("Added (highlight)%d(default). Move and set them up in Meteor's HUD editor; most show only when they have something to say.", added);
        return SINGLE_SUCCESS;
    }

    private int remove(HudElementInfo<?> only) {
        List<HudElement> gone = new ArrayList<>();
        for (Place place : PLACES) if (only == null || only == place.info()) gone.addAll(find(place.info()));
        gone.forEach(HudElement::remove);
        info("Took (highlight)%d(default) off the screen.", gone.size());
        return SINGLE_SUCCESS;
    }

    private static List<HudElement> find(HudElementInfo<?> info) {
        List<HudElement> found = new ArrayList<>();
        for (HudElement element : Hud.get()) if (element.info == info) found.add(element);
        return found;
    }
}
