package dev.onfocus.addon.wither;

/** The game's own numbers for what an end crystal does to a wither, and when the wither can be hurt again. */
public final class WitherBlast {
    /** An end crystal's explosion reaches twice its power of 6. */
    public static final double REACH = 12;
    /** Ticks after a hit during which another one of the same strength does nothing. */
    public static final int IMMUNE_TICKS = 10;
    private static final float ARMOR = 4;

    /**
     * @param distance from the explosion to the wither's feet
     * @param exposure how much of the wither the explosion sees, 0 to 1
     * @return health the wither loses, its armor counted in. Difficulty only changes what players take.
     */
    public static float damage(double distance, double exposure) {
        if (distance > REACH || exposure <= 0) return 0;
        double impact = (1 - distance / REACH) * exposure;
        float raw = (float) ((impact * impact + impact) / 2 * 7 * REACH + 1);
        float armor = Math.max(ARMOR * 0.2f, ARMOR - raw / 2);
        return raw * (1 - armor / 25);
    }

    /**
     * Whether a hit sent now lands once the wither can be hurt again. The client hears of a hit late and
     * its own hits arrive late, so by the time one lands the wither is a whole ping further than it looks.
     *
     * @param hurtTime  the wither's hurt time as the client sees it, 10 down to 0
     * @param sinceLast ticks since the last hit was sent
     */
    public static boolean canHurt(int hurtTime, long sinceLast, int pingTicks) {
        // One tick less than the ping: a hit that comes too early is lost, a late one only waits
        return sinceLast >= IMMUNE_TICKS && hurtTime <= Math.max(0, Math.min(pingTicks, 6) - 1);
    }

    private WitherBlast() {}
}
