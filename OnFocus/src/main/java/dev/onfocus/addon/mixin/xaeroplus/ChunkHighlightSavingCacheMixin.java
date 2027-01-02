package dev.onfocus.addon.mixin.xaeroplus;

import dev.onfocus.addon.modules.XaeroDelete;
import it.unimi.dsi.fastutil.longs.Long2LongMap;
import it.unimi.dsi.fastutil.longs.LongCollection;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import net.minecraft.client.MinecraftClient;
import net.minecraft.registry.RegistryKey;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.world.World;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.Unique;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

import java.util.concurrent.CompletableFuture;

/**
 * Makes XaeroPlus' "Delete Highlights" last, see {@link XaeroDelete}. It takes the selected chunks
 * out of the new chunks and right after that out of the inverse ones (checked, not new): the ones
 * that were new are put among the inverse ones then. Both are this class, told apart by name.
 * <p>
 * The methods are given with the game's names at runtime and in development, as nothing remaps the
 * names of another mod's methods. If XaeroPlus changes, deleting works as it does without OnFocus.
 */
@Pseudo
@Mixin(targets = "xaeroplus.feature.highlights.ChunkHighlightSavingCache", remap = false)
public abstract class ChunkHighlightSavingCacheMixin {
    @Unique private static final String ONFOCUS$NEW = "XaeroPlusPaletteNewChunks";
    @Unique private static final String ONFOCUS$NOT_NEW = "XaeroPlusPaletteNewChunksInverse";
    @Unique private static final String ONFOCUS$REMOVE = "removeHighlights(Lit/unimi/dsi/fastutil/longs/LongCollection;Lnet/minecraft/class_5321;)V";
    @Unique private static final String ONFOCUS$REMOVE_DEV = "removeHighlights(Lit/unimi/dsi/fastutil/longs/LongCollection;Lnet/minecraft/registry/RegistryKey;)V";

    /** What is being deleted, and which of it was new: known at once for what the map has loaded, later for the rest. */
    @Unique private static LongCollection onfocus$deleting;
    @Unique private static LongOpenHashSet onfocus$wereNew;
    @Unique private static CompletableFuture<Long2LongMap> onfocus$stored;

    @Shadow public abstract String name();
    @Shadow public abstract boolean isHighlighted(int x, int z, RegistryKey<World> dimension);
    @Shadow public abstract void addHighlight(int x, int z, RegistryKey<World> dimension);
    @Shadow public abstract CompletableFuture<Long2LongMap> getHighlightsInCustomWindow(int regionX, int regionZ, int regions, RegistryKey<World> dimension);

    @Inject(method = {ONFOCUS$REMOVE, ONFOCUS$REMOVE_DEV}, at = @At("HEAD"), require = 0)
    private void onfocus$rememberNew(LongCollection chunks, RegistryKey<World> dimension, CallbackInfo ci) {
        if (!ONFOCUS$NEW.equals(name())) return;
        onfocus$deleting = null;
        if (chunks.isEmpty() || !XaeroDelete.deletesForGood()) return;

        LongOpenHashSet wereNew = new LongOpenHashSet();
        int minX = Integer.MAX_VALUE, maxX = Integer.MIN_VALUE, minZ = Integer.MAX_VALUE, maxZ = Integer.MIN_VALUE;
        for (var it = chunks.iterator(); it.hasNext(); ) {
            long chunk = it.nextLong();
            int x = ChunkPos.getPackedX(chunk), z = ChunkPos.getPackedZ(chunk);
            if (isHighlighted(x, z, dimension)) wereNew.add(chunk);
            minX = Math.min(minX, x);
            maxX = Math.max(maxX, x);
            minZ = Math.min(minZ, z);
            maxZ = Math.max(maxZ, z);
        }
        // The map only has loaded what it shows, and a selection can reach out of that
        int regionX = (minX + maxX) / 2 >> 5, regionZ = (minZ + maxZ) / 2 >> 5;
        int regions = Math.max(maxX - minX, maxZ - minZ) / 2 / 32 + 2;
        onfocus$stored = getHighlightsInCustomWindow(regionX, regionZ, regions, dimension);
        onfocus$wereNew = wereNew;
        onfocus$deleting = chunks;
    }

    @Inject(method = {ONFOCUS$REMOVE, ONFOCUS$REMOVE_DEV}, at = @At("RETURN"), require = 0)
    private void onfocus$keepAsNotNew(LongCollection chunks, RegistryKey<World> dimension, CallbackInfo ci) {
        if (onfocus$deleting != chunks || !ONFOCUS$NOT_NEW.equals(name())) return;
        LongOpenHashSet wereNew = onfocus$wereNew;
        CompletableFuture<Long2LongMap> stored = onfocus$stored;
        onfocus$deleting = null;
        onfocus$wereNew = null;
        onfocus$stored = null;

        for (var it = wereNew.iterator(); it.hasNext(); ) onfocus$add(it.nextLong(), dimension);
        stored.thenAcceptAsync(found -> {
            for (var it = chunks.iterator(); it.hasNext(); ) {
                long chunk = it.nextLong();
                if (!wereNew.contains(chunk) && found.containsKey(chunk)) onfocus$add(chunk, dimension);
            }
        }, MinecraftClient.getInstance());
    }

    @Unique
    private void onfocus$add(long chunk, RegistryKey<World> dimension) {
        addHighlight(ChunkPos.getPackedX(chunk), ChunkPos.getPackedZ(chunk), dimension);
    }
}
