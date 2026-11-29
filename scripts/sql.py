types = [
    "Cabinet Hinge",
    "Curtain Rod",
    "Drain",
    "Faucet",
    "Handle(set)?",
    "Lever",
    "Mirror",
    "Shower (Diverter|Head|Arm)",
    "Towel Bar",
    "Door Knob",
    "Deadbolt",
    "Drawer Pull",
    "Wall Sconces",
]
finishes = ["Matte (Black|White)", "Gold", "Chrome", "Brass", "Bronze"]
descriptors = [
    "Antique",
    "Rubbed",
    "Modern",
    "Bright",
    "Venetian",
    "French",
    "Aged",
    "Champagne",
    "Satin",
    "Polished",
    "Brushed",
    "Matte",
]

patterns = [
    f"({'|'.join(descriptors)}) ({'|'.join(finishes)})",
    rf"({'|'.join(types)})\b.*\b({'|'.join(finishes)})",
    rf"({'|'.join(finishes)})\b.*\b({'|'.join(types)})",
]

for pattern in patterns:
    print(
        f"INSERT INTO filter_words (word) VALUES ('{pattern}') ON CONFLICT DO NOTHING;"
    )
