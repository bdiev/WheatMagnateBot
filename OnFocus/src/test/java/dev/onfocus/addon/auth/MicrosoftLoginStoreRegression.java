package dev.onfocus.addon.auth;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.UUID;

public final class MicrosoftLoginStoreRegression {
    public static void run() throws IOException {
        UUID firstId = UUID.fromString("069a79f4-44e9-4726-a5be-fca90e38aaf5");
        UUID secondId = UUID.fromString("a7dc0783-394f-40c1-baf3-ba151aaebc3b");
        String oldId = firstId.toString().replace("-", "");
        Path folder = Files.createTempDirectory("onfocus-login-test-");
        Path legacy = folder.resolve("microsoft-login.json");
        try {
            Files.writeString(legacy, """
                {"username":"OldName","uuid":"%s","refreshToken":"legacy"}
                """.formatted(oldId));
            require(MicrosoftLogin.load(folder, firstId).refreshToken().equals("legacy"), "Read existing login by profile ID");
            require(MicrosoftLogin.load(folder, secondId) == null, "Reject another profile's legacy login");

            var second = new MicrosoftLogin.Saved("SecondPlayer", secondId.toString(), "second");
            MicrosoftLogin.save(folder, second);
            require(MicrosoftLogin.load(folder, firstId).refreshToken().equals("legacy"), "Preserve legacy login after another profile signs in");
            var rotated = new MicrosoftLogin.Saved("NewName", firstId.toString(), "rotated");
            MicrosoftLogin.save(folder, rotated);
            require(rotated.equals(MicrosoftLogin.load(folder, firstId)), "Use the rotated token after a name change");
            require(second.equals(MicrosoftLogin.load(folder, secondId)), "Keep separate profiles");

            require(MicrosoftLogin.forget(folder, firstId), "Forget the current profile");
            require(MicrosoftLogin.load(folder, firstId) == null, "Do not fall back to a forgotten legacy token");
            require(second.equals(MicrosoftLogin.load(folder, secondId)), "Preserve the other profile");

            Path saved = folder.resolve("microsoft-logins").resolve(secondId + ".json");
            Files.writeString(saved, "{");
            try {
                MicrosoftLogin.load(folder, secondId);
                throw new AssertionError("A damaged login must report a read error");
            } catch (IOException expected) {
                require(expected.getMessage().contains("Invalid saved Microsoft login"), "Explain why the login could not be read");
            }
        } finally {
            try (var files = Files.walk(folder)) {
                for (Path path : files.sorted(Comparator.reverseOrder()).toList()) Files.delete(path);
            }
        }
    }

    private static void require(boolean condition, String reason) {
        if (!condition) throw new AssertionError(reason);
    }
}
