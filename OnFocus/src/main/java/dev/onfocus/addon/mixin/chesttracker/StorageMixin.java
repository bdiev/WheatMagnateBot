package dev.onfocus.addon.mixin.chesttracker;

import dev.onfocus.addon.OnFocusAddon;
import net.minecraft.registry.RegistryWrapper;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;
import red.jackf.chesttracker.impl.memory.MemoryBankImpl;
import red.jackf.chesttracker.impl.storage.Storage;

import java.util.Map;
import java.util.WeakHashMap;

/**
 * Chest Tracker keeps a server's memory bank loaded until the next join and saves it only then, with the
 * new connection's registries. The enchantments in it belong to the old connection's, so every one fails
 * to encode: the save is lost, and with enough of them the chained error overflows the stack and crashes
 * the game. A bank is saved right after it's loaded or created, so the registries of its first save are
 * the ones its items belong to: they are used for all its later saves too.
 */
@Mixin(value = Storage.class, remap = false)
public abstract class StorageMixin {
    @Unique
    private static final Map<MemoryBankImpl, RegistryWrapper.WrapperLookup> onfocus$registries = new WeakHashMap<>();

    @ModifyArg(method = "save", index = 1, at = @At(value = "INVOKE",
        target = "Lred/jackf/chesttracker/impl/storage/backend/Backend;save"))
    private static RegistryWrapper.WrapperLookup onfocus$saveWithOwnRegistries(MemoryBankImpl bank, RegistryWrapper.WrapperLookup current) {
        RegistryWrapper.WrapperLookup own = onfocus$registries.get(bank);
        if (own == null) {
            if (current != null) onfocus$registries.put(bank, current);
            return current;
        }
        if (own != current) OnFocusAddon.LOG.info("[ChestTracker] Saving {} with the registries of the connection it was loaded on", bank.getId());
        return own;
    }
}
