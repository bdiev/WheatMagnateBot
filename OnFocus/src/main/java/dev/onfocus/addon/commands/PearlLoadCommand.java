package dev.onfocus.addon.commands;

import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import dev.onfocus.addon.modules.PearlLoad;
import meteordevelopment.meteorclient.commands.Command;
import meteordevelopment.meteorclient.systems.modules.Modules;
import net.minecraft.command.CommandSource;

/** {@code .pearl-load [word]}: which base Pearl Load asks at, or picks another one. */
public class PearlLoadCommand extends Command {
    public PearlLoadCommand() {
        super("pearl-load", "Picks the base Pearl Load loads your pearl at, by its word from the bases setting; without a word, shows the active base.");
    }

    @Override
    public void build(LiteralArgumentBuilder<CommandSource> builder) {
        builder.executes(context -> {
            info(Modules.get().get(PearlLoad.class).describeBases());
            return SINGLE_SUCCESS;
        });
        builder.then(argument("word", StringArgumentType.word())
            .suggests((context, suggestions) -> {
                for (PearlLoad.Base base : Modules.get().get(PearlLoad.class).bases()) suggestions.suggest(base.word());
                return suggestions.buildFuture();
            })
            .executes(context -> {
                PearlLoad module = Modules.get().get(PearlLoad.class);
                String word = StringArgumentType.getString(context, "word");
                if (module.setActiveBase(word)) info("Pearl Load now loads at (highlight)%s(default).", word.toLowerCase(java.util.Locale.ROOT));
                else error("No base \"%s\" in Pearl Load's bases (%s). Add it as word=loader.", word, module.baseWords());
                return SINGLE_SUCCESS;
            }));
    }
}
