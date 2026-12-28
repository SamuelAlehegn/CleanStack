package com.acme.shop.domain;

import module java.base;

/**
 * A message produced by the application.
 *
 * <p>The sealed hierarchy gives the domain one exhaustive set of greeting
 * shapes, and the factory uses a pattern switch with an explicit null case.
 * On Java 25 the module import replaces incidental {@code java.base} imports.
 */
public sealed interface Greeting permits Greeting.Simple, Greeting.Personalized {

    DateTimeFormatter TIME_FORMAT = DateTimeFormatter.ofPattern("HH:mm:ss", Locale.ROOT);

    /**
     * @return the greeting text
     */
    String message();

    /**
     * @param name the recipient name; null or blank values fall back to {@code world}
     * @param time the time to include in the greeting
     * @return a simple or personalized greeting
     */
    static Greeting of(String name, LocalTime time) {
        var formattedTime = TIME_FORMAT.format(time);
        return switch (name) {
            case null -> new Simple("Hello, world! The time is %s.".formatted(formattedTime));
            default -> {
                var recipient = name.strip();
                yield recipient.isEmpty()
                        ? new Simple("Hello, world! The time is %s.".formatted(formattedTime))
                        : new Personalized(recipient, formattedTime);
            }
        };
    }

    /** A greeting without a named recipient. */
    record Simple(String message) implements Greeting {
        public Simple {
            if (message == null || message.isBlank()) {
                throw new IllegalArgumentException("message must not be blank");
            }
        }
    }

    /** A greeting addressed to a named recipient. */
    record Personalized(String recipient, String time) implements Greeting {
        public Personalized {
            if (recipient == null || recipient.isBlank()) {
                throw new IllegalArgumentException("recipient must not be blank");
            }
            if (time == null || time.isBlank()) {
                throw new IllegalArgumentException("time must not be blank");
            }
        }

        @Override
        public String message() {
            return "Hello, %s! The time is %s.".formatted(recipient, time);
        }
    }

    // <cleanstack:user-code id="domain.greeting.custom" checksum="sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855">
    // </cleanstack:user-code>
}
