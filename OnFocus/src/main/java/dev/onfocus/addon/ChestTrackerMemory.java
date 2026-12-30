package dev.onfocus.addon;

import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.item.ItemStack;
import net.minecraft.util.math.BlockPos;
import red.jackf.chesttracker.api.memory.MemoryBankAccess;
import red.jackf.chesttracker.api.providers.ProviderUtils;

import java.util.List;

/** What the Chest Tracker mod remembers about containers. Nothing here loads its classes unless it is installed. */
public final class ChestTrackerMemory {
    private static final boolean INSTALLED = FabricLoader.getInstance().isModLoaded("chesttracker");

    private ChestTrackerMemory() {
    }

    public static boolean isInstalled() {
        return INSTALLED;
    }

    /** Whether the memory of this server is loaded: a moment after joining it is not yet. */
    public static boolean isLoaded() {
        return INSTALLED && Access.isLoaded();
    }

    /** The stacks (some may be empty) the container in the player's dimension held when last closed, or null if it is not known. */
    public static List<ItemStack> itemsAt(BlockPos pos) {
        return INSTALLED ? Access.itemsAt(pos) : null;
    }

    private static final class Access {
        private static boolean isLoaded() {
            return MemoryBankAccess.INSTANCE.getLoaded().isPresent();
        }

        private static List<ItemStack> itemsAt(BlockPos pos) {
            return MemoryBankAccess.INSTANCE.getLoaded()
                .flatMap(bank -> bank.getMemory(ProviderUtils.getPlayersCurrentKey(), pos))
                .map(memory -> memory.fullItems())
                .orElse(null);
        }
    }
}
