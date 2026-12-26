package dev.onfocus.addon.commands;

import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import meteordevelopment.meteorclient.commands.Command;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.render.Freecam;
import net.minecraft.command.CommandSource;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.EntityHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

/**
 * {@code .copy-coords}: copies the block coordinates of what the crosshair is on as "x y z". The
 * site's coordinate fields take that text pasted into any one of them.
 */
public class CopyCoordsCommand extends Command {
    /** Out of reach, blocks are still found this far away. */
    private static final double MAX_DISTANCE = 128;

    public CopyCoordsCommand() {
        super("copy-coords", "Copies the coordinates of the block or entity you are looking at, ready to paste on the site.", "cc");
    }

    @Override
    public void build(LiteralArgumentBuilder<CommandSource> builder) {
        builder.executes(context -> {
            copy();
            return SINGLE_SUCCESS;
        });
    }

    private void copy() {
        HitResult hit = mc.crosshairTarget;
        if (hit == null || hit.getType() == HitResult.Type.MISS) hit = farBlock();

        BlockPos pos;
        String name;
        if (hit instanceof EntityHitResult entityHit) {
            pos = entityHit.getEntity().getBlockPos();
            name = entityHit.getEntity().getName().getString();
        } else if (hit instanceof BlockHitResult blockHit && hit.getType() == HitResult.Type.BLOCK) {
            pos = blockHit.getBlockPos();
            name = mc.world.getBlockState(pos).getBlock().getName().getString();
        } else {
            error("You are not looking at anything.");
            return;
        }

        String coords = pos.getX() + " " + pos.getY() + " " + pos.getZ();
        mc.keyboard.setClipboard(coords);
        info("Copied (highlight)%s(default): %s.", coords, name);
    }

    /** The block looked at beyond the reach, from the free camera when it is on. */
    private HitResult farBlock() {
        Freecam freecam = Modules.get().get(Freecam.class);
        Vec3d from = mc.player.getEyePos();
        Vec3d direction = mc.player.getRotationVec(1);
        if (freecam.isActive()) {
            from = new Vec3d(freecam.pos.x, freecam.pos.y, freecam.pos.z);
            direction = Vec3d.fromPolar(freecam.pitch, freecam.yaw);
        }
        return mc.world.raycast(new RaycastContext(from, from.add(direction.multiply(MAX_DISTANCE)),
            RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.NONE, mc.player));
    }
}
