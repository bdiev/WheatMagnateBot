package dev.onfocus.addon.sponge;

/** What a sponge is expected to drain, run with the explorer regressions. */
public final class SpongeFieldRegression {
    private static final int RADIUS = 14;

    public static void run() {
        smallPool();
        openOcean();
        limit();
        wallStopsIt();
        noWaterBeside();
    }

    /** Everything solid but a box of sources from {@code from} to {@code to}, relative to the center. */
    private static SpongeField pool(int fromX, int toX, int fromY, int toY, int fromZ, int toZ) {
        SpongeField field = new SpongeField(RADIUS);
        for (int x = -RADIUS; x <= RADIUS; x++) {
            for (int y = -RADIUS; y <= RADIUS; y++) {
                for (int z = -RADIUS; z <= RADIUS; z++) {
                    boolean water = x >= fromX && x <= toX && y >= fromY && y <= toY && z >= fromZ && z <= toZ;
                    field.set(at(field, x, y, z), water ? SpongeField.WATER | SpongeField.SOURCE : y > toY ? 0 : SpongeField.SOLID);
                }
            }
        }
        return field;
    }

    private static int at(SpongeField field, int x, int y, int z) {
        return field.index(x + RADIUS, y + RADIUS, z + RADIUS);
    }

    private static void smallPool() {
        SpongeField field = pool(-1, 1, 0, 0, -1, 1);
        SpongeField.Drain inside = field.drain(at(field, 0, 0, 0));
        check(inside.sources() == 9 && inside.lasting() == 9, "a 3x3 pool is drained from the middle: " + inside);
        SpongeField.Drain above = field.drain(at(field, 0, 1, 0));
        check(above.sources() == 9 && above.lasting() == 9, "a 3x3 pool is drained from above: " + above);
    }

    private static void openOcean() {
        SpongeField field = pool(-RADIUS, RADIUS, -RADIUS, 0, -RADIUS, RADIUS);
        SpongeField.Drain drain = field.drain(at(field, 0, 0, 0));
        check(drain.sources() == 65, "a sponge in the ocean takes 64 blocks and its own: " + drain.sources());
        check(drain.lasting() == 1, "the ocean fills the holes up, all but the sponge's place: " + drain.lasting());
    }

    private static void limit() {
        // A 1x1 canal: 6 blocks each way and no more; what is left has one source beside every hole
        SpongeField field = pool(-RADIUS, RADIUS, 0, 0, 0, 0);
        SpongeField.Drain drain = field.drain(at(field, 0, 0, 0));
        check(drain.sources() == 13 && drain.lasting() == 13, "a canal is drained for 6 blocks each way: " + drain);
    }

    private static void wallStopsIt() {
        SpongeField field = pool(-3, 3, 0, 0, -1, 1);
        for (int z = -1; z <= 1; z++) field.set(at(field, 1, 0, z), SpongeField.SOLID);
        SpongeField.Drain drain = field.drain(at(field, 0, 0, 0));
        check(drain.sources() == 12, "a wall stops the sponge: " + drain.sources());
    }

    private static void noWaterBeside() {
        SpongeField field = pool(-1, 1, 0, 0, -1, 1);
        check(!field.touchesWater(at(field, 0, 2, 0)), "two blocks above the pool a sponge is of no use");
        check(field.touchesWater(at(field, 0, 1, 0)), "right above the pool it is");
    }

    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    private SpongeFieldRegression() {}
}
