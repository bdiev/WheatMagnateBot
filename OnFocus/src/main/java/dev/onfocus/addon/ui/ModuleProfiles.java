package dev.onfocus.addon.ui;

import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.systems.modules.Module;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.nbt.NbtIo;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.List;

/** Named sets of a module's settings, a file for every module in onfocus/profiles. */
public final class ModuleProfiles {
    private final Module module;
    private final Path file;
    private NbtCompound profiles = new NbtCompound();
    /** The file is there but can't be read: it is not written over. */
    private boolean broken;

    public ModuleProfiles(Module module) {
        this.module = module;
        file = FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("profiles").resolve(module.name + ".nbt");
        if (!Files.exists(file)) return;
        try {
            NbtCompound read = NbtIo.read(file);
            if (read != null) profiles = read;
        } catch (IOException | RuntimeException e) {
            broken = true;
            OnFocusAddon.LOG.error("Could not read the profiles in {}", file, e);
        }
    }

    public List<String> names() {
        return profiles.getKeys().stream().sorted(String.CASE_INSENSITIVE_ORDER).toList();
    }

    /** Whether the module's settings are the ones saved under this name. */
    public boolean matches(String name) {
        return values(profiles.getCompound(name)).equals(values(module.settings.toTag()));
    }

    /** Without what only says how the window looked. */
    private static NbtCompound values(NbtCompound settings) {
        NbtCompound values = new NbtCompound();
        for (var element : settings.getList("groups", net.minecraft.nbt.NbtElement.COMPOUND_TYPE)) {
            NbtCompound group = (NbtCompound) element;
            values.put(group.getString("name"), group.getList("settings", net.minecraft.nbt.NbtElement.COMPOUND_TYPE));
        }
        return values;
    }

    public boolean save(String name) {
        NbtCompound before = profiles.copy();
        profiles.put(name, module.settings.toTag());
        return write(before);
    }

    public boolean delete(String name) {
        NbtCompound before = profiles.copy();
        profiles.remove(name);
        return write(before);
    }

    public void load(String name) {
        if (profiles.contains(name)) module.settings.fromTag(profiles.getCompound(name).copy());
    }

    private boolean write(NbtCompound before) {
        try {
            if (broken) throw new IOException("The file could not be read before, it is kept as it is");
            Files.createDirectories(file.getParent());
            Path temp = file.resolveSibling(file.getFileName() + ".tmp");
            NbtIo.write(profiles, temp);
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
            return true;
        } catch (IOException e) {
            profiles = before;
            OnFocusAddon.LOG.error("Could not write the profiles to {}", file, e);
            return false;
        }
    }
}
