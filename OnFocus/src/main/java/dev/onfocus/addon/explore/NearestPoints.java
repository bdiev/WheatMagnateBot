package dev.onfocus.addon.explore;

import java.util.Arrays;
import java.util.Comparator;

/** Which few of many points are the nearest to the player, without flickering between two about as far off. */
public final class NearestPoints {
    /** One not shown yet has to be this much nearer than one that is to take its place. */
    static final double KEEP = 0.9;

    private NearestPoints() {}

    /** The {@code count} nearest points to (x, z), all of them for 0; {@code shown} are the ones picked till now. */
    public static boolean[] pick(double[] xs, double[] zs, boolean[] shown, int count, double x, double z) {
        boolean[] picked = new boolean[xs.length];
        if (count <= 0 || count >= xs.length) {
            Arrays.fill(picked, true);
            return picked;
        }
        double[] away = new double[xs.length];
        Integer[] order = new Integer[xs.length];
        for (int i = 0; i < xs.length; i++) {
            away[i] = Math.hypot(xs[i] - x, zs[i] - z) * (shown[i] ? KEEP : 1);
            order[i] = i;
        }
        Arrays.sort(order, Comparator.comparingDouble(i -> away[i]));
        for (int k = 0; k < count; k++) picked[order[k]] = true;
        return picked;
    }
}
