/** Beder en AI om kode, der passer til appen. */
export const mockupPrompt = `Lav skærmen som én samlet HTML-fil, der kan åbnes direkte i en browser.
- Al CSS i ét <style> og al JS i ét <script> i samme fil. Ingen React, Vue eller andre frameworks.
- Læg farver, fonte og afstande som CSS-variabler i :root, og brug dem i resten af koden.
- Brug sigende klassenavne på dansk eller engelsk, fx .prisliste og .knap-koeb, og semantiske tags som header, nav, main og button.
- Skriv indholdet direkte i HTML'en i stedet for at lave det med JavaScript.
- Skærmen skal virke på både mobil og computer.
- Svar kun med koden i én kodeblok.`

export const convertPrompt = `Lav det, du lige har lavet, om fra React (eller et andet framework) til almindelig HTML. Udseende og indhold skal være præcis det samme.

${mockupPrompt}`
