package dev.onfocus.addon.work;

import dev.onfocus.addon.CursorGuard;
import dev.onfocus.addon.InventoryLock;
import meteordevelopment.meteorclient.MeteorClient;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.utils.Utils;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.component.EnchantmentEffectComponentTypes;
import net.minecraft.component.type.AttributeModifiersComponent;
import net.minecraft.component.type.EquippableComponent;
import net.minecraft.enchantment.EnchantmentHelper;
import net.minecraft.enchantment.Enchantments;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.entity.LivingEntity;
import net.minecraft.entity.attribute.EntityAttributes;
import net.minecraft.item.ItemStack;

import java.util.function.Predicate;
import java.util.function.ToDoubleFunction;

import static meteordevelopment.meteorclient.MeteorClient.mc;

/**
 * Elytra for flying, chestplate for the ground. A wish stays until it can be carried out: an elytra goes on as soon as the
 * inventory is free, a chestplate not before the player stands on the ground. Listens on its own, as the module
 * asking for the chestplate is switched off by then.
 */
public final class ChestSwap {
    /** Ticks a new player (joined, respawned, changed world) has before the inventory is trusted to have arrived. */
    private static final int INVENTORY_TICKS = 20;

    private enum Wish { NONE, ELYTRA, CHESTPLATE }

    private final Runnable noElytra;
    private Wish wish = Wish.NONE;

    /** @param noElytra told when an elytra is wanted and there is none to put on */
    public ChestSwap(Runnable noElytra) {
        this.noElytra = noElytra;
        MeteorClient.EVENT_BUS.subscribe(this);
    }

    public void wantElytra() {
        wish = Wish.ELYTRA;
    }

    public void wantChestplate() {
        wish = Wish.CHESTPLATE;
    }

    public void forget() {
        wish = Wish.NONE;
    }

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (wish == Wish.NONE || mc.player == null || mc.world == null || !mc.player.isAlive() || mc.player.isSpectator()
            || mc.player.age < INVENTORY_TICKS) return;
        ItemStack worn = mc.player.getEquippedStack(EquipmentSlot.CHEST);
        boolean elytra = wish == Wish.ELYTRA;
        // Already as wished; or the elytra was taken off by hand meanwhile, and what is worn now is the player's choice
        if (elytra ? canGlide(worn) : !worn.contains(DataComponentTypes.GLIDER)) {
            wish = Wish.NONE;
            return;
        }
        if (!elytra && (!mc.player.isOnGround() || mc.player.isGliding())) return;
        // A container is open, something is on the cursor or another module is at work: next tick
        if (!Hands.canClickInventory() || CursorGuard.clickedThisTick() || !InventoryLock.available(this, InventoryLock.ARMOR)) return;

        wish = Wish.NONE;
        int slot = stuck(worn) ? -1 : elytra ? best(ChestSwap::canGlide, ChestSwap::durability) : best(ChestSwap::isChestplate, ChestSwap::protection);
        if (slot < 0) {
            if (elytra) noElytra.run();
            return;
        }
        InventoryLock.claim(this, InventoryLock.ARMOR);
        Hands.wearOnChest(slot);
    }

    /** Whether an elytra that still works is in the inventory. */
    public static boolean hasElytra() {
        return Hands.find(ChestSwap::canGlide, 0, 36) >= 0;
    }

    private static int best(Predicate<ItemStack> filter, ToDoubleFunction<ItemStack> value) {
        int best = -1;
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = Hands.stack(slot);
            if (filter.test(stack) && (best < 0 || value.applyAsDouble(stack) > value.applyAsDouble(Hands.stack(best)))) best = slot;
        }
        return best;
    }

    private static boolean canGlide(ItemStack stack) {
        return LivingEntity.canGlideWith(stack, EquipmentSlot.CHEST);
    }

    /** Not one with Curse of Binding: it would never come off for the elytra again. */
    private static boolean isChestplate(ItemStack stack) {
        EquippableComponent equippable = stack.get(DataComponentTypes.EQUIPPABLE);
        return equippable != null && equippable.slot() == EquipmentSlot.CHEST && !stack.contains(DataComponentTypes.GLIDER) && !stuck(stack);
    }

    private static boolean stuck(ItemStack stack) {
        return EnchantmentHelper.hasAnyEnchantmentsWith(stack, EnchantmentEffectComponentTypes.PREVENT_ARMOR_CHANGE);
    }

    private static double durability(ItemStack stack) {
        return stack.getMaxDamage() - stack.getDamage();
    }

    /** Armor points: one takes 4% off a hit, and so does a level of Protection. Of two equal ones the less worn. */
    private static double protection(ItemStack stack) {
        double[] sum = {0};
        stack.getOrDefault(DataComponentTypes.ATTRIBUTE_MODIFIERS, AttributeModifiersComponent.DEFAULT).applyModifiers(EquipmentSlot.CHEST, (attribute, modifier) -> {
            if (attribute.equals(EntityAttributes.ARMOR)) sum[0] += modifier.value();
            else if (attribute.equals(EntityAttributes.ARMOR_TOUGHNESS)) sum[0] += modifier.value() / 2;
        });
        return sum[0] + Utils.getEnchantmentLevel(stack, Enchantments.PROTECTION) + durability(stack) / 100_000;
    }
}
