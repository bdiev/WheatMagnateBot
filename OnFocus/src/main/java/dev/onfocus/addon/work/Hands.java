package dev.onfocus.addon.work;

import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.client.gui.screen.ingame.InventoryScreen;
import net.minecraft.item.ItemStack;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

import java.util.function.Predicate;

import static meteordevelopment.meteorclient.MeteorClient.mc;

/** What every module that places, breaks and moves items asks: may it work now, where is an item, what does a look hit. */
public final class Hands {
    /** The chest armor slot in the player's own screen handler. */
    private static final int CHEST_SLOT_ID = 6;

    private Hands() {}

    public static boolean canWork() {
        return pauseReason() == null;
    }

    /** Why a module can't use the player's hands right now, or null if it can. */
    public static String pauseReason() {
        if (mc.player == null || mc.world == null || mc.interactionManager == null) return "not in a world";
        if (!mc.player.isAlive()) return "you are dead";
        if (mc.getCameraEntity() != mc.player || mc.player.isSpectator()) return "you are spectating";
        if (!mc.player.getAbilities().allowModifyWorld) return "blocks can't be changed here";
        if (mc.player.hasVehicle()) return "you are riding";
        if (mc.player.isUsingItem()) return "an item is being used";
        if (mc.currentScreen instanceof InventoryScreen) {
            // It might be the tool or the last items to place, which would look like they ran out
            if (!mc.player.playerScreenHandler.getCursorStack().isEmpty()) return "an item is on the cursor";
        } else if (mc.currentScreen instanceof HandledScreen) return "a container is open";
        if (mc.options.attackKey.isPressed() || mc.options.useKey.isPressed()) return "you hold a mouse button";
        return null;
    }

    /** Clicks in the inventory need its own handler open, and nothing on the cursor. */
    public static boolean canClickInventory() {
        return mc.player.currentScreenHandler == mc.player.playerScreenHandler && mc.player.playerScreenHandler.getCursorStack().isEmpty();
    }

    /**
     * Puts the item of an inventory slot on the chest, what was worn goes to that slot. Swaps through the hotbar, never
     * through the cursor: a click going wrong with the inventory closed would leave an item on an invisible cursor. Needs
     * {@link #canClickInventory}.
     */
    public static void wearOnChest(int slot) {
        // Not through the held slot: an item being used there would be interrupted
        int hotbar = slot < 9 ? slot : (mc.player.getInventory().selectedSlot + 1) % 9;
        if (slot >= 9) swap(slot, hotbar);
        swap(CHEST_SLOT_ID, hotbar);
        if (slot >= 9) swap(slot, hotbar);
    }

    private static void swap(int slotId, int hotbar) {
        mc.interactionManager.clickSlot(mc.player.playerScreenHandler.syncId, slotId, hotbar, SlotActionType.SWAP, mc.player);
    }

    public static ItemStack stack(int slot) {
        return mc.player.getInventory().getStack(slot);
    }

    /** @return the first slot from {@code from} up to, not including, {@code to}; -1 if none */
    public static int find(Predicate<ItemStack> filter, int from, int to) {
        for (int slot = from; slot < to; slot++) if (filter.test(stack(slot))) return slot;
        return -1;
    }

    /** Items in the hotbar and the main inventory. */
    public static int count(Predicate<ItemStack> filter) {
        int count = 0;
        for (int slot = 0; slot < 36; slot++) if (filter.test(stack(slot))) count += stack(slot).getCount();
        return count;
    }

    public static BlockHitResult trace(float yaw, float pitch, double reach, RaycastContext.FluidHandling fluids) {
        Vec3d eye = mc.player.getEyePos();
        Vec3d end = eye.add(Vec3d.fromPolar(pitch, yaw).multiply(reach));
        return mc.world.raycast(new RaycastContext(eye, end, RaycastContext.ShapeType.OUTLINE, fluids, mc.player));
    }
}
