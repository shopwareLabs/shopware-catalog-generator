/**
 * Customer data - invented names, companies and addresses for the demo customers of the blueprint.
 *
 * Neutral for every store type. The surnames and company names are made up on purpose, so no
 * combination names a real person or company. Postcodes have the format of their country.
 */

/** Names and addresses of one country */
export interface CustomerCountryData {
    /** ISO 3166-1 alpha-2 code (Shopware `country.iso`) */
    countryIso: string;
    /** Relative share of the customers */
    weight: number;
    firstNames: { mr: readonly string[]; mrs: readonly string[] };
    lastNames: readonly string[];
    /** Street with a "{n}" placeholder for the house number */
    streets: readonly string[];
    cities: readonly { zipcode: string; city: string }[];
    companySuffix: string;
    /** VAT ID with "#" for digits; undefined when the country has none */
    vatIdPattern?: string;
}

export const CUSTOMER_COUNTRIES: readonly CustomerCountryData[] = [
    {
        countryIso: "DE",
        weight: 40,
        firstNames: {
            mr: ["Jonas", "Felix", "Lukas", "Henrik", "Emil", "Matthias"],
            mrs: ["Lena", "Clara", "Mia", "Johanna", "Frieda", "Katrin"],
        },
        lastNames: [
            "Birkenhain",
            "Sonnfelder",
            "Lindwasser",
            "Morgenbach",
            "Tannhöfer",
            "Kieselbrück",
            "Wiesengrün",
            "Haselmoor",
        ],
        streets: ["Beispielstraße {n}", "Musterweg {n}", "Am Probeplatz {n}", "Demoallee {n}"],
        cities: [
            { zipcode: "20095", city: "Hamburg" },
            { zipcode: "50667", city: "Köln" },
            { zipcode: "04109", city: "Leipzig" },
            { zipcode: "70173", city: "Stuttgart" },
            { zipcode: "48143", city: "Münster" },
        ],
        companySuffix: "GmbH",
        vatIdPattern: "DE000000###",
    },
    {
        countryIso: "US",
        weight: 18,
        firstNames: {
            mr: ["Ethan", "Caleb", "Owen", "Marcus", "Wyatt", "Julian"],
            mrs: ["Hazel", "Naomi", "Chloe", "Audrey", "Paige", "Sadie"],
        },
        lastNames: [
            "Maplecrest",
            "Riverstead",
            "Stonebrooke",
            "Pinehollow",
            "Clearwick",
            "Oakenridge",
            "Fernvale",
            "Sandhurley",
        ],
        streets: ["{n} Sample Street", "{n} Example Avenue", "{n} Demo Lane", "{n} Test Drive"],
        cities: [
            { zipcode: "97201", city: "Portland" },
            { zipcode: "80202", city: "Denver" },
            { zipcode: "78701", city: "Austin" },
            { zipcode: "02108", city: "Boston" },
            { zipcode: "60601", city: "Chicago" },
        ],
        companySuffix: "Inc.",
    },
    {
        countryIso: "AT",
        weight: 10,
        firstNames: {
            mr: ["Florian", "Valentin", "Raphael", "Konstantin"],
            mrs: ["Theresa", "Magdalena", "Valerie", "Elisa"],
        },
        lastNames: ["Almenrauscher", "Gipfelreiter", "Seetaler", "Bergwieser", "Föhrenau"],
        streets: ["Beispielgasse {n}", "Musterring {n}", "Probezeile {n}"],
        cities: [
            { zipcode: "1010", city: "Wien" },
            { zipcode: "5020", city: "Salzburg" },
            { zipcode: "8010", city: "Graz" },
            { zipcode: "6020", city: "Innsbruck" },
        ],
        companySuffix: "GmbH",
        vatIdPattern: "ATU00000###",
    },
    {
        countryIso: "CH",
        weight: 8,
        firstNames: {
            mr: ["Nico", "Reto", "Andrin", "Laurin"],
            mrs: ["Alina", "Seraina", "Ladina", "Noemi"],
        },
        lastNames: ["Silberhorner", "Matterwies", "Gletschbühl", "Enzianer", "Talbrunner"],
        streets: ["Beispielstrasse {n}", "Mustergasse {n}", "Probeweg {n}"],
        cities: [
            { zipcode: "8001", city: "Zürich" },
            { zipcode: "3011", city: "Bern" },
            { zipcode: "4051", city: "Basel" },
            { zipcode: "6003", city: "Luzern" },
        ],
        companySuffix: "AG",
        vatIdPattern: "CHE000000###MWST",
    },
    {
        countryIso: "NL",
        weight: 9,
        firstNames: {
            mr: ["Daan", "Sem", "Thijs", "Ruben"],
            mrs: ["Sanne", "Femke", "Lotte", "Noor"],
        },
        lastNames: ["Tulpenveld", "Windmolenaar", "Duinwater", "Polderhuis", "Zeewolde-Berk"],
        streets: ["Voorbeeldstraat {n}", "Testlaan {n}", "Demokade {n}"],
        cities: [
            { zipcode: "1012 AB", city: "Amsterdam" },
            { zipcode: "3511 CD", city: "Utrecht" },
            { zipcode: "3011 EB", city: "Rotterdam" },
            { zipcode: "5611 GH", city: "Eindhoven" },
        ],
        companySuffix: "B.V.",
        vatIdPattern: "NL000000###B01",
    },
    {
        countryIso: "FR",
        weight: 8,
        firstNames: {
            mr: ["Théo", "Bastien", "Rémi", "Mathis"],
            mrs: ["Élodie", "Manon", "Capucine", "Inès"],
        },
        lastNames: ["Boisclairval", "Fontbelle", "Ventdoré", "Prélavande", "Montfleuret"],
        streets: ["{n} rue de l'Exemple", "{n} avenue du Modèle", "{n} place de la Démo"],
        cities: [
            { zipcode: "75003", city: "Paris" },
            { zipcode: "69002", city: "Lyon" },
            { zipcode: "33000", city: "Bordeaux" },
            { zipcode: "44000", city: "Nantes" },
        ],
        companySuffix: "SARL",
        vatIdPattern: "FR00000000###",
    },
    {
        countryIso: "GB",
        weight: 7,
        firstNames: {
            mr: ["Alfie", "Rowan", "Hugo", "Callum"],
            mrs: ["Imogen", "Poppy", "Beatrix", "Freya"],
        },
        lastNames: ["Applewhistle", "Thornberrow", "Meadowgate", "Pennyfold", "Larkhampton"],
        streets: ["{n} Example Road", "{n} Sample Close", "{n} Demo Terrace"],
        cities: [
            { zipcode: "M1 1AE", city: "Manchester" },
            { zipcode: "BS1 4DJ", city: "Bristol" },
            { zipcode: "LS1 4AP", city: "Leeds" },
            { zipcode: "EH1 1YZ", city: "Edinburgh" },
        ],
        companySuffix: "Ltd",
        vatIdPattern: "GB000000###",
    },
];

/** Neutral second word of a company name ("Birkenhain Trading GmbH") */
export const COMPANY_WORDS: readonly string[] = [
    "Demo Trading",
    "Sample Supplies",
    "Example Services",
    "Demo Partners",
    "Sample Group",
    "Example Solutions",
];

/** Customer tags (business tags only go to business accounts) */
export const CUSTOMER_TAGS = {
    any: ["VIP", "Newsletter subscriber", "Regular customer"],
    business: ["Key account", "Wholesale"],
} as const;
