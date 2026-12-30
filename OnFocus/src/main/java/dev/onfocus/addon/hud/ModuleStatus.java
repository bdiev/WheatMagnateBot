package dev.onfocus.addon.hud;

/**
 * What a working module shows in {@link WorkHud}.
 *
 * @param text     how far it is, "340 / 512"
 * @param progress 0 to 1, or below 0 when there is no end to count to
 * @param pause    why it isn't working right now, or null
 */
public record ModuleStatus(String text, double progress, String pause) {
    /** Messages for the chat are longer: a card has room for their first sentence. */
    public ModuleStatus {
        if (pause != null) {
            int end = pause.indexOf(". ");
            if (end > 0) pause = pause.substring(0, end);
            if (pause.endsWith(".")) pause = pause.substring(0, pause.length() - 1);
        }
    }

    public static ModuleStatus of(String text) {
        return new ModuleStatus(text, -1, null);
    }

    public static ModuleStatus of(int done, int total, String pause) {
        return new ModuleStatus(done + " / " + total, total <= 0 ? -1 : Math.min(1, (double) done / total), pause);
    }

    /** A module that has something to show. */
    public interface Source {
        /** @return null when there is nothing to show now */
        ModuleStatus status();
    }
}
