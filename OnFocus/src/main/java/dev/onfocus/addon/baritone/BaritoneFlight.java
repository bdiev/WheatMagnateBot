package dev.onfocus.addon.baritone;

import baritone.api.BaritoneAPI;
import baritone.api.IBaritone;
import baritone.api.process.IElytraProcess;
import dev.onfocus.addon.OnFocusAddon;
import net.minecraft.util.math.BlockPos;

import java.lang.reflect.Field;
import java.util.AbstractList;
import java.util.ArrayList;
import java.util.List;

/**
 * Reads the route of Baritone's elytra process ({@code #elytra}), for Elytra Control to fly it. Like
 * {@link BaritoneElytraBridge} it may only be touched behind {@code BaritoneUtils.IS_AVAILABLE}.
 * <p>
 * The route isn't in Baritone's API, and its two builds - Meteor's and the plain baritone-api jar - obfuscate the classes
 * around it differently. With both in the mods folder the plain one runs. So the fields are found by their types, not names.
 */
public final class BaritoneFlight {
    private static Field behaviorField, managerField, pathField;
    private static Class<?> resolvedFor;
    private static boolean failed;

    private BaritoneFlight() {
    }

    private static IBaritone baritone() {
        return BaritoneAPI.getProvider().getPrimaryBaritone();
    }

    /** Whether the elytra process has a destination and nothing else in Baritone (a pause, say) is in control instead. */
    public static boolean inControl() {
        IElytraProcess process = baritone().getElytraProcess();
        return process.isActive() && !failed
            && baritone().getPathingControlManager().mostRecentInControl().orElse(null) == process;
    }

    /** Whether it is over its landing spot, the last block of the route, and wants to go straight down. */
    public static boolean landing() {
        return baritone().getElytraProcess().displayName0().endsWith("Landing");
    }

    /** The route now, empty while it is being computed. Baritone puts a new list in place when it changes, never edits one. */
    @SuppressWarnings("unchecked")
    public static List<BlockPos> path() {
        IElytraProcess process = baritone().getElytraProcess();
        try {
            if (resolvedFor != process.getClass()) resolve(process.getClass());
            Object behavior = behaviorField.get(process);
            if (behavior == null) return List.of();
            Object path = pathField.get(managerField.get(behavior));
            return path == null ? List.of() : (List<BlockPos>) path;
        } catch (ReflectiveOperationException | RuntimeException e) {
            failed = true;
            OnFocusAddon.LOG.error("[ElytraControl] This Baritone keeps its elytra route somewhere else, can't fly it", e);
            return List.of();
        }
    }

    /** The process holds the behaviour, that its path manager, and that the route: the only list of a class of Baritone's own. */
    private static void resolve(Class<?> process) throws NoSuchFieldException {
        for (Field behavior : own(process)) for (Field manager : own(behavior.getType())) for (Field path : own(manager.getType())) {
            if (!AbstractList.class.isAssignableFrom(path.getType())) continue;
            behavior.setAccessible(true);
            manager.setAccessible(true);
            path.setAccessible(true);
            behaviorField = behavior;
            managerField = manager;
            pathField = path;
            resolvedFor = process;
            return;
        }
        throw new NoSuchFieldException("elytra route in " + process.getName());
    }

    private static List<Field> own(Class<?> type) {
        List<Field> fields = new ArrayList<>();
        for (Field field : type.getDeclaredFields()) {
            String name = field.getType().getName();
            if (name.startsWith("baritone.") && !name.startsWith("baritone.api.")) fields.add(field);
        }
        return fields;
    }

    private static Boolean autoJump;

    /** Baritone would walk off to a ledge to jump from; Elytra Control takes off where it stands. Off only while its code runs. */
    public static void holdAutoJump() {
        if (autoJump != null) return;
        autoJump = BaritoneAPI.getSettings().elytraAutoJump.value;
        BaritoneAPI.getSettings().elytraAutoJump.value = false;
    }

    public static void releaseAutoJump() {
        if (autoJump == null) return;
        BaritoneAPI.getSettings().elytraAutoJump.value = autoJump;
        autoJump = null;
    }

    public static int minimumDurability() {
        return BaritoneAPI.getSettings().elytraMinimumDurability.value;
    }
}
