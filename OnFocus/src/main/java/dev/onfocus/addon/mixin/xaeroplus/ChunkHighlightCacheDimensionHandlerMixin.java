package dev.onfocus.addon.mixin.xaeroplus;

import com.google.common.util.concurrent.ListenableFuture;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Pseudo;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

/**
 * XaeroPlus reads the highlights the map moves to from its file before it writes what was deleted
 * there. Highlights deleted out of the map's sight were back when it moved to them, until the world
 * was joined again. Written first, they stay deleted: the file's work is done in the order it's given.
 */
@Pseudo
@Mixin(targets = "xaeroplus.feature.highlights.ChunkHighlightCacheDimensionHandler", remap = false)
public abstract class ChunkHighlightCacheDimensionHandlerMixin {
    @Shadow public abstract ListenableFuture<?> flushStaleToRemoveChunks();

    @Inject(method = "moveWindow0", at = @At("HEAD"), require = 0)
    private void onfocus$writeDeletedFirst(CallbackInfoReturnable<ListenableFuture<?>> cir) {
        flushStaleToRemoveChunks();
    }
}
