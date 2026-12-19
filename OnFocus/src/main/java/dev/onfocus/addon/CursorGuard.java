package dev.onfocus.addon;

import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.utils.player.ChatUtils;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.client.network.ClientPlayerEntity;
import net.minecraft.item.ItemStack;
import net.minecraft.network.packet.c2s.play.ClickSlotC2SPacket;
import net.minecraft.screen.slot.SlotActionType;

import java.util.ArrayDeque;

/**
 * Always on. A module that moves items with the inventory closed takes them on the cursor; if its last
 * click goes wrong (lag, a refused click, a wrong guess of what the server holds), the item stays on an
 * invisible cursor: gone from the inventory, and back in hand only when the inventory is opened. This
 * puts such an item back after a grace period and names the code behind the last clicks, in the chat and
 * in onfocus/logs/cursor-guard.log.
 */
public final class CursorGuard {
    /** Modules do their clicks within a tick or a few: a stack held longer than this is lost. */
    private static final int GRACE_TICKS = 40;
    private static final int RETRY_TICKS = 10;
    private static final int KEPT_CLICKS = 6;
    private static final ModuleLog LOG = new ModuleLog("cursor-guard", "CursorGuard");

    /** The player's age (one per client tick) when code last clicked in the closed inventory, or -1. */
    private static volatile int lastClickAge = -1;

    private final MinecraftClient mc = MinecraftClient.getInstance();

    /**
     * Whether some code already clicked in the closed inventory this tick. A second module clicking in the same
     * tick works from the same guess of the slots and can leave a stack on the cursor: it should wait a tick.
     */
    public static boolean clickedThisTick() {
        ClientPlayerEntity player = MinecraftClient.getInstance().player;
        return player != null && lastClickAge == player.age;
    }
    private final ArrayDeque<String> clicks = new ArrayDeque<>();
    private int heldTicks;
    private boolean own;
    private boolean warnedFull;

    @EventHandler
    private void onSend(PacketEvent.Send event) {
        if (own || !(event.packet instanceof ClickSlotC2SPacket click) || click.getSyncId() != 0) return;
        if (mc.currentScreen instanceof HandledScreen) return; // the player's own clicks
        if (mc.player != null) lastClickAge = mc.player.age;
        if (clicks.size() >= KEPT_CLICKS) clicks.removeFirst();
        clicks.addLast("%s slot %d button %d by %s".formatted(click.getActionType(), click.getSlot(), click.getButton(), caller()));
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        ClientPlayerEntity player = mc.player;
        if (player == null || mc.interactionManager == null || player.isCreative()
            || player.currentScreenHandler != player.playerScreenHandler || mc.currentScreen instanceof HandledScreen) {
            heldTicks = 0;
            return;
        }
        ItemStack cursor = player.playerScreenHandler.getCursorStack();
        if (cursor.isEmpty()) {
            heldTicks = 0;
            warnedFull = false;
            return;
        }
        if (++heldTicks < GRACE_TICKS) return;

        String what = cursor.getCount() + " " + cursor.getName().getString();
        String history = clicks.isEmpty() ? "no clicks seen with the inventory closed" : String.join("; ", clicks);
        int slot = roomFor(player, cursor);
        if (slot < 0) {
            if (!warnedFull) {
                warnedFull = true;
                LOG.warn("%s is on the cursor and the inventory is full | last clicks: %s".formatted(what, history));
                ChatUtils.warning("%s is stuck on the cursor and the inventory is full: open the inventory to put it away.", what);
            }
            return;
        }

        own = true;
        try {
            mc.interactionManager.clickSlot(0, slot < 9 ? 36 + slot : slot, 0, SlotActionType.PICKUP, player);
        } finally {
            own = false;
        }
        heldTicks = GRACE_TICKS - RETRY_TICKS; // part of the stack may not have fitted
        LOG.warn("Put back %s left on the cursor into inventory slot %d | last clicks: %s".formatted(what, slot, history));
        ChatUtils.warning("Put back %s that was left on the cursor. Last click: %s", what, clicks.isEmpty() ? "unknown" : clicks.getLast());
    }

    /** An inventory index (0-8 hotbar, 9-35 main) to put the stack in: a matching stack with room first, then an empty slot. */
    private static int roomFor(ClientPlayerEntity player, ItemStack cursor) {
        for (int i = 0; i < 36; i++) {
            ItemStack stack = player.getInventory().getStack(i);
            if (!stack.isEmpty() && ItemStack.areItemsAndComponentsEqual(stack, cursor) && stack.getCount() < stack.getMaxCount()) return i;
        }
        for (int i = 9; i < 36; i++) if (player.getInventory().getStack(i).isEmpty()) return i;
        for (int i = 0; i < 9; i++) if (player.getInventory().getStack(i).isEmpty()) return i;
        return -1;
    }

    /** The first frame of the code that asked for the click, past the game, Meteor's helpers and the event bus. */
    private static String caller() {
        for (StackTraceElement frame : Thread.currentThread().getStackTrace()) {
            String name = frame.getClassName();
            if (name.startsWith("java.") || name.startsWith("jdk.") || name.startsWith("net.minecraft.") || name.startsWith("com.mojang.")
                || name.startsWith("io.netty.") || name.startsWith("org.spongepowered.") || name.startsWith("meteordevelopment.orbit.")
                || name.startsWith("meteordevelopment.meteorclient.utils.player.InvUtils")
                || name.startsWith("meteordevelopment.meteorclient.events.")
                || name.equals("meteordevelopment.meteorclient.MeteorClient")
                || name.startsWith("dev.onfocus.addon.mixin.") || name.equals(CursorGuard.class.getName())) continue;
            return name.substring(name.lastIndexOf('.') + 1) + "." + frame.getMethodName() + ":" + frame.getLineNumber();
        }
        return "unknown";
    }
}
