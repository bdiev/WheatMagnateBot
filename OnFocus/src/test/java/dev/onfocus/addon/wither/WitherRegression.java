package dev.onfocus.addon.wither;

/** Crystal damage, hit timing and obsidian pillars of Wither Aura, run with the explorer regressions. */
public final class WitherRegression {
    public static void run() {
        damage();
        timing();
        pillar();
        midAir();
    }

    private static void damage() {
        float beside = WitherBlast.damage(1, 1), below = WitherBlast.damage(5, 1);
        check(beside > 70 && beside < 80, "a crystal beside the wither: " + beside);
        check(below > 34 && below < 42, "a crystal 5 blocks below: " + below);
        check(WitherBlast.damage(2, 0.5) < WitherBlast.damage(2, 1), "cover takes damage away");
        check(WitherBlast.damage(12.5, 1) == 0 && WitherBlast.damage(1, 0) == 0, "out of reach or behind a wall");
    }

    private static void timing() {
        check(WitherBlast.canHurt(0, 10, 0), "ready again after 10 ticks");
        check(!WitherBlast.canHurt(0, 9, 5), "never two hits within 10 ticks");
        check(!WitherBlast.canHurt(1, 20, 0), "without ping the hurt time runs out first");
        check(WitherBlast.canHurt(2, 20, 3) && !WitherBlast.canHurt(3, 20, 3), "with ping a little earlier");
        check(!WitherBlast.canHurt(8, 20, 40), "a huge ping doesn't mean hitting at any time");
    }

    /** Flat ground at the bottom, free space above. */
    private static SupportField ground() {
        SupportField field = new SupportField(3);
        for (int x = 0; x < 7; x++) for (int y = 0; y < 7; y++) for (int z = 0; z < 7; z++) {
            field.set(field.index(x, y, z), y == 0 ? SupportField.SOLID : SupportField.FREE);
        }
        return field;
    }

    private static void pillar() {
        SupportField field = ground();
        field.solve(4, false);
        int top = field.index(3, 4, 3);
        check(field.cost(field.index(3, 1, 3)) == 1, "on the ground: one block");
        check(field.cost(top) == 4 && field.first(top) == field.index(3, 1, 3), "4 up: a pillar from the ground");
        check(field.passes(top, field.index(3, 2, 3)) && !field.passes(top, field.index(3, 5, 3)), "the pillar goes up from below");
        check(field.cost(field.index(3, 5, 3)) == 0, "5 up is more than allowed");
        check(field.cost(field.index(3, 0, 3)) == 0, "the ground itself is taken");

        field.set(field.index(3, 3, 3), SupportField.SOLID);
        field.solve(4, false);
        check(field.cost(top) == 1, "one placed earlier is built on");
    }

    private static void midAir() {
        SupportField field = ground();
        field.solve(1, true);
        int top = field.index(3, 6, 3);
        check(field.cost(top) == 1 && field.first(top) == top, "with air place one block is enough");
    }

    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }

    private WitherRegression() {}
}
