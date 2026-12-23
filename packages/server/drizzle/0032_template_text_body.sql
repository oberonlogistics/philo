-- The plain-text part's own source (#175). Null: made from the HTML when sent.
ALTER TABLE `email_templates` ADD `text_body` text;
