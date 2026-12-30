package dev.onfocus.addon.work;

import meteordevelopment.meteorclient.utils.player.Rotations;
import net.minecraft.client.option.KeyBinding;
import net.minecraft.entity.Entity;
import net.minecraft.registry.tag.FluidTags;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;

import static meteordevelopment.meteorclient.MeteorClient.mc;

/**
 * Walks straight to something lying nearby with the movement keys. Nothing is ever broken, unlike with a
 * pathfinder: it refuses to go on in front of lava or a drop of more than 2 blocks, and it can't get past
 * a wall it can't jump over, so the caller limits the time.
 */
public final class Walker {
    private boolean walking;

    public boolean walking() {
        return walking;
    }

    /** @return false when it isn't safe to go on */
    public boolean walkTo(Entity target) {
        Vec3d feet = mc.player.getPos();
        if (target.getPos().subtract(feet).horizontalLength() < 0.3) {
            stop();
            return true;
        }
        float yaw = (float) Rotations.getYaw(target.getPos());
        if (dangerous(BlockPos.ofFloored(feet.add(Vec3d.fromPolar(0, yaw).multiply(0.8))))) return false;
        mc.player.setYaw(yaw);
        mc.options.forwardKey.setPressed(true);
        // Steps up a block, and keeps afloat in water
        mc.options.jumpKey.setPressed(mc.player.horizontalCollision && mc.player.isOnGround() || mc.player.isTouchingWater());
        walking = true;
        return true;
    }

    public void stop() {
        if (!walking) return;
        walking = false;
        // Back to what the keyboard really holds
        KeyBinding.updatePressedStates();
    }

    private static boolean dangerous(BlockPos ahead) {
        if (mc.world.getFluidState(ahead).isIn(FluidTags.LAVA)) return true;
        for (int down = 1; down <= 3; down++) {
            BlockPos pos = ahead.down(down);
            if (mc.world.getFluidState(pos).isIn(FluidTags.LAVA)) return true;
            if (!mc.world.getBlockState(pos).getCollisionShape(mc.world, pos).isEmpty() || mc.world.getFluidState(pos).isIn(FluidTags.WATER)) return false;
        }
        return true; // a fall of more than 2 blocks
    }
}
