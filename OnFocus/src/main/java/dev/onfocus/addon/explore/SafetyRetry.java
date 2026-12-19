package dev.onfocus.addon.explore;

/**
 * Pauses before rejoining after leaving the server over a flight problem that threatened nobody's life.
 * Each one soon after the last waits longer; a while of good flight starts the pauses over.
 */
public final class SafetyRetry {
    private static final int[] PAUSE_SECONDS = {60, 120, 300, 600};
    private static final int STABLE_TICKS = 2 * 60 * 20;
    /** Falling without wings costs up to about 100 blocks an attempt, so keep room for one more. */
    private static final int FALL_MARGIN = 192;

    private int retries;
    private int flownTicks;

    /** Counts a retry and returns the seconds to wait before it. */
    public int next() {
        flownTicks = 0;
        return PAUSE_SECONDS[Math.min(retries++, PAUSE_SECONDS.length - 1)];
    }

    /** A tick of normal flight along the route. */
    public void flown() {
        if (++flownTicks >= STABLE_TICKS) retries = 0;
    }

    public void reset() {
        retries = flownTicks = 0;
    }

    /** Rejoining puts the player back in the same fall, with the server remembering how far it fell. */
    public static boolean deadlyFall(boolean onGround, boolean gliding, double velocityY, double y, double groundY) {
        return !onGround && !gliding && velocityY <= -0.5 && y - groundY < FALL_MARGIN;
    }
}
