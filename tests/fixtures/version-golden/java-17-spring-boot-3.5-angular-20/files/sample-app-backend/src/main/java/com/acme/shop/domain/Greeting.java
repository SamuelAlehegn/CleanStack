package com.acme.shop.domain;

/**
 * A message produced by the application.
 *
 * @param message the greeting text
 */
public record Greeting(String message) {

    public Greeting {
        if (message == null || message.isBlank()) {
            throw new IllegalArgumentException("message must not be blank");
        }
    }

    // <cleanstack:user-code id="domain.greeting.custom" checksum="sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855">
    // </cleanstack:user-code>
}
