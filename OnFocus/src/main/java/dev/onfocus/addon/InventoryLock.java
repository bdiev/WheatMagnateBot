package dev.onfocus.addon;

import dev.onfocus.addon.modules.AutoEat;
import dev.onfocus.addon.modules.SetShulker;
import meteordevelopment.meteorclient.MeteorClient;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.orbit.EventHandler;
import meteordevelopment.orbit.EventPriority;

/**
 * Keeps the addon's modules from touching the inventory or the selected hotbar slot at the same time.
 * Two modules clicking in one tick work from the same guess of what the server holds, and the second
 * one's clicks land on items the first has just moved: items get swapped wrong or left on the cursor.
 * <p>
 * A module claims the tick before it clicks or switches slots: within a tick the first claim wins, and
 * a claim of a higher priority still goes through. Work that takes many ticks (eating, packing the gear
 * shulker) holds the inventory meanwhile: only a higher priority gets past it, so a totem is never
 * held up.
 */
public final class InventoryLock {
    public static final int TOTEM = 100;
    public static final int FOOD = 80;
    public static final int GEAR = 70;
    public static final int ARMOR = 60;
    public static final int MEND = 40;
    public static final int WORK = 20;

    private static final InventoryLock INSTANCE = new InventoryLock();

    private static long tick;
    private static long ownedTick = -1;
    private static Object tickOwner;
    private static int tickPriority;
    private static Object holder;
    private static int holderPriority;

    private InventoryLock() {}

    public static void init() {
        MeteorClient.EVENT_BUS.subscribe(INSTANCE);
    }

    /** Whether a claim would go through now, without making it: for work that has to be put off as a whole. */
    public static boolean available(Object who, int priority) {
        if (holder != null && holder != who && holderPriority >= priority) return false;
        return ownedTick != tick || tickOwner == who || tickPriority < priority;
    }

    /** @return whether {@code who} may click or switch slots now; if so, the tick is its own */
    public static boolean claim(Object who, int priority) {
        if (!available(who, priority)) return false;
        tickOwner = who;
        tickPriority = priority;
        ownedTick = tick;
        return true;
    }

    /** Before every module's tick: who is in the middle of something long. */
    @EventHandler(priority = EventPriority.HIGHEST)
    private void onTick(TickEvent.Pre event) {
        tick++;
        holder = null;
        holderPriority = 0;
        Modules modules = Modules.get();
        if (modules == null) return;
        AutoEat eat = modules.get(AutoEat.class);
        if (eat != null && eat.isActive() && eat.isBusy() && !eat.waitsForContainer()) hold(eat, FOOD);
        SetShulker shulker = modules.get(SetShulker.class);
        if (shulker != null && shulker.isActive() && shulker.busy()) hold(shulker, GEAR);
    }

    private static void hold(Object who, int priority) {
        if (priority <= holderPriority) return;
        holder = who;
        holderPriority = priority;
    }
}
