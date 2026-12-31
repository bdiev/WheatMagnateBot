package dev.onfocus.addon.ui;

import java.util.List;

/** A module that can say what it has and what it lacks, shown at the top of its window before it is even turned on. */
public interface Readiness {
    enum Level { OK, WARNING, MISSING }

    record Check(Level level, String text) {
        /** @param fine whether all is well; otherwise the module can't work */
        public static Check need(boolean fine, String ready, String missing) {
            return new Check(fine ? Level.OK : Level.MISSING, fine ? ready : missing);
        }

        /** @param fine whether all is well; otherwise the module works, but not as well */
        public static Check better(boolean fine, String ready, String missing) {
            return new Check(fine ? Level.OK : Level.WARNING, fine ? ready : missing);
        }
    }

    /** Asked twice a second while the window is open, only in a world. */
    List<Check> readiness();
}
